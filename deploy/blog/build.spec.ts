import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error -- plain ESM build script without type declarations
import { buildOutputs, loadArticles, parseArticle, renderSitemap } from './build.mjs';

const landingDir = join(process.cwd(), 'deploy/landing');
type Article = { slug: string; path: string; title: string; description: string; toc: unknown[]; translationOf?: string };
const articles = loadArticles() as Article[];
const englishArticles = loadArticles('en') as Article[];
const outputs = buildOutputs() as Map<string, string>;

const page = (path: string) =>
  new JSDOM(readFileSync(join(landingDir, path), 'utf8')).window.document;

const russianPages = ['blog/index.html', ...articles.map((a) => `blog/${a.slug}/index.html`)];
const englishPages = ['blog/en/index.html', ...englishArticles.map((a) => `blog/en/${a.slug}/index.html`)];
const blogPages = [...russianPages, ...englishPages];

describe('blog build', () => {
  it('committed output matches the article sources', () => {
    for (const [path, content] of outputs) {
      expect(existsSync(path), `${path} is missing — run node deploy/blog/build.mjs`).toBe(true);
      expect(readFileSync(path, 'utf8'), `${path} is stale — run node deploy/blog/build.mjs`).toBe(content);
    }
  });

  it('has the first batch of articles with unique titles', () => {
    expect(articles.length).toBeGreaterThanOrEqual(6);
    expect(new Set(articles.map((a) => a.title)).size).toBe(articles.length);
  });

  it('lists every blog page in the sitemap and keeps the other pages', () => {
    const sitemap = readFileSync(join(landingDir, 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://vezdepost.ru/</loc>');
    expect(sitemap).toContain('<loc>https://vezdepost.ru/privacy/</loc>');
    expect(sitemap).toContain('<loc>https://vezdepost.ru/blog/</loc>');
    for (const path of blogPages) {
      expect(sitemap).toContain(`<loc>https://vezdepost.ru/${path.replace(/index\.html$/, '')}</loc>`);
    }
  });

  it('replaces stale blog entries in the sitemap', () => {
    const current = `<urlset>
  <url><loc>https://vezdepost.ru/</loc><lastmod>2026-10-02</lastmod></url>
  <url><loc>https://vezdepost.ru/blog/removed/</loc><lastmod>2026-01-01</lastmod></url>
</urlset>`;
    const next = renderSitemap(current, []);
    expect(next).toContain('https://vezdepost.ru/</loc>');
    expect(next).not.toContain('/blog/');
  });

  it.each(blogPages)('%s has valid SEO markup', (path) => {
    const document = page(path);
    const url = `https://vezdepost.ru/${path.replace(/index\.html$/, '')}`;
    expect(document.documentElement.lang).toBe(englishPages.includes(path) ? 'en' : 'ru');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(url);
    expect(document.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(url);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    const description = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    expect(description.length).toBeGreaterThan(70);
    expect(description.length).toBeLessThanOrEqual(200);
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      expect(() => JSON.parse(script.textContent || '')).not.toThrow();
    }
    expect(document.head.innerHTML).toContain('GTM-5JNQTLP2');
    expect(document.querySelector('script[src*="gtag/js?id=G-NG6Q7F0Z9N"]')).not.toBeNull();
    expect(document.querySelector('script[src="/blog/blog.js"]')).not.toBeNull();
    expect(document.querySelector('a[href="https://app.vezdepost.ru"]')).not.toBeNull();
  });

  it.each(blogPages)('%s has no broken internal links', (path) => {
    const document = page(path);
    for (const link of document.querySelectorAll('a[href^="/"]')) {
      const href = link.getAttribute('href')!;
      const [pathname, hash] = href.split('#');
      const file = pathname.endsWith('/') ? `${pathname}index.html` : pathname === '/privacy' ? '/privacy/index.html' : pathname;
      expect(existsSync(join(landingDir, file)), `${path}: ${href}`).toBe(true);
      if (hash && pathname === '/' + path.replace(/index\.html$/, '')) {
        expect(document.getElementById(hash), `${path}: ${href}`).not.toBeNull();
      }
    }
  });

  it('translates every article with the same number of sections', () => {
    expect(englishArticles.map((a) => a.translationOf).sort()).toEqual(articles.map((a) => a.slug).sort());
    for (const article of englishArticles) {
      const original = articles.find((a) => a.slug === article.translationOf)!;
      expect(article.toc.length, article.slug).toBe(original.toc.length);
    }
  });

  it.each(blogPages)('%s links to its translation and back', (path) => {
    const url = `/${path.replace(/index\.html$/, '')}`;
    const language = englishPages.includes(path) ? 'en' : 'ru';
    const document = page(path);
    const links = Object.fromEntries(
      [...document.querySelectorAll('.language-switcher a')].map((a) => [a.getAttribute('hreflang'), a.getAttribute('href')])
    );
    expect(links[language]).toBe(url);
    const other = page(`${links[language === 'en' ? 'ru' : 'en']!.slice(1)}index.html`);
    expect(other.querySelector(`.language-switcher a[hreflang="${language}"]`)?.getAttribute('href')).toBe(url);
    for (const [code, href] of Object.entries(links)) {
      expect(document.querySelector(`link[rel="alternate"][hreflang="${code}"]`)?.getAttribute('href')).toBe(`https://vezdepost.ru${href}`);
    }
  });

  it.each(englishPages.slice(1))('%s has no Russian outside quoted interface labels', (path) => {
    const article = page(path).querySelector('main')!.textContent!;
    expect(article.replace(/«[^»]*»/g, '')).not.toMatch(/[а-яё]/i);
  });

  it('builds a table of contents from h2 anchors', () => {
    const document = page(`blog/${articles[0].slug}/index.html`);
    const tocLinks = [...document.querySelectorAll('.toc a')];
    expect(tocLinks.length).toBeGreaterThan(2);
    for (const link of tocLinks) {
      expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    }
  });

  it('rejects articles that would break the page contract', () => {
    const meta = JSON.stringify({
      title: 't', h1: 'h', description: 'd', published: '2026-10-07', updated: '2026-10-07', lead: 'l', card: 'c',
    });
    expect(() => parseArticle('x', `<!--${meta}--><h2>No id</h2>`)).toThrow(/id/);
    expect(() => parseArticle('x', `<!--${meta}--><h1>Twice</h1>`)).toThrow(/h1/);
    expect(() => parseArticle('x', '<p>no meta</p>')).toThrow(/метаданных/);
    expect(() => parseArticle('x', `<!--${meta.replace('"lead":"l",', '')}--><p></p>`)).toThrow(/lead/);
  });
});

describe('IndexNow', () => {
  it('serves the key file that indexnow.mjs announces', () => {
    const script = readFileSync(join(process.cwd(), 'deploy/blog/indexnow.mjs'), 'utf8');
    const key = script.match(/const KEY = '([0-9a-f]{32})'/)?.[1];
    expect(key).toBeDefined();
    expect(readFileSync(join(landingDir, `${key}.txt`), 'utf8')).toBe(key);
  });
});

describe('llms.txt', () => {
  it('links every blog article for AI search engines', () => {
    const llms = readFileSync(join(landingDir, 'llms.txt'), 'utf8');
    expect(llms.startsWith('# Vezdepost\n')).toBe(true);
    for (const article of [...articles, ...englishArticles]) {
      expect(llms, article.slug).toContain(`(https://vezdepost.ru${article.path})`);
    }
  });
});

describe('landing links to the blog', () => {
  const landing = readFileSync(join(landingDir, 'index.html'), 'utf8');

  it('shows the blog in the navigation and footer', () => {
    const document = new JSDOM(landing).window.document;
    expect(document.querySelector('.nav-links a[href="/blog/"]')).not.toBeNull();
    expect(document.querySelector('footer a[href="/blog/"]')).not.toBeNull();
  });

  it.each(blogPages)('%s repeats the landing menu and points at its sections', (path) => {
    const dom = new JSDOM(landing, { runScripts: 'outside-only', url: 'https://vezdepost.ru/' });
    const home = dom.window.document;
    dom.window.eval(home.querySelector('script#landing-i18n')!.textContent || '');
    (dom.window as any).__landingI18n.applyLanguage(englishPages.includes(path) ? 'en' : 'ru');
    const menu = (document: Document) =>
      [...document.querySelectorAll('.nav-links a')].map((a) => [a.textContent, a.getAttribute('href'), a.className]);
    const expected = menu(home).map(([text, href, name]) => [text, href!.startsWith('#') ? `/${href}` : href, name]);
    expect(menu(page(path))).toEqual(expected);
    for (const [, href] of expected) {
      if (href!.startsWith('/#')) expect(home.getElementById(href!.slice(2)), href!).not.toBeNull();
    }
  });

  it('styles the blog header like the landing header', () => {
    // the header CSS lives in two files; a drift moves the menu on every transition
    const blogCss = readFileSync(join(landingDir, 'blog/blog.css'), 'utf8');
    const blogHtml = readFileSync(join(landingDir, 'blog/index.html'), 'utf8').replace(
      '<link rel="stylesheet" href="/blog/blog.css">',
      `<style>${blogCss}</style>`
    );
    const header = (html: string) => {
      const { window } = new JSDOM(html);
      const style = (selector: string, properties: string[]) => {
        const computed = window.getComputedStyle(window.document.querySelector(selector)!);
        return properties.map((name) => `${selector} ${name}: ${computed.getPropertyValue(name)}`);
      };
      const box = ['display', 'gap', 'height', 'padding', 'margin-left', 'font-size', 'font-weight', 'letter-spacing'];
      return [
        ...style('.nav', [...box, 'max-width']),
        ...style('.nav-logo', box),
        ...style('.nav-logo img', ['width', 'height']),
        ...style('.nav-links', box),
        ...style('.nav-links a', ['padding', 'font-size', 'font-weight']),
        ...style('.language-switcher', box),
        ...style('.language-switcher :first-child', ['padding', 'font-weight']),
      ];
    };
    expect(header(blogHtml)).toEqual(header(landing));
    // jsdom ignores selector specificity, so the button is compared by its rule
    const button = landing.match(/\n  \.nav \.btn (\{[^}]*\})/)?.[1];
    expect(button).toBeDefined();
    expect(blogCss).toContain(`\n.btn-small ${button}`);
    const shortMenu = /@media \(max-width: (\d+)px\) \{ \.nav-wide \{ display: none; \} \}/;
    expect(blogCss.match(shortMenu)?.[1]).toBeDefined();
    expect(blogCss.match(shortMenu)?.[1]).toBe(landing.match(shortMenu)?.[1]);
  });

  it('carries the blog language over to the landing', () => {
    const dom = new JSDOM(readFileSync(join(landingDir, 'blog/en/index.html'), 'utf8'), {
      runScripts: 'outside-only',
      url: 'https://vezdepost.ru/blog/en/',
    });
    const { window } = dom;
    window.eval(readFileSync(join(landingDir, 'blog/blog.js'), 'utf8'));
    window.document.addEventListener('click', (e) => e.preventDefault());
    const click = (selector: string) => window.document.querySelector<HTMLElement>(selector)!.click();
    click('.nav-links a[href="/blog/en/"]');
    expect(window.localStorage.getItem('vezdepost-language')).toBeNull();
    click('.nav-links a[href="/#pricing"]');
    expect(window.localStorage.getItem('vezdepost-language')).toBe('en');
  });

  it('opens a section at once when coming from another page', () => {
    // smooth scrolling is on only after load, otherwise /#pricing flies through the whole page
    expect(landing).not.toMatch(/html\s*\{[^}]*scroll-behavior/);
    const dom = new JSDOM(landing, { runScripts: 'outside-only' });
    const script = dom.window.document.querySelector('script#landing-smooth-scroll');
    vi.useFakeTimers();
    try {
      dom.window.setTimeout = setTimeout as never;
      dom.window.eval(script!.textContent || '');
      const root = dom.window.document.documentElement;
      expect(root.classList.contains('smooth-scroll')).toBe(false);
      dom.window.dispatchEvent(new dom.window.Event('load'));
      vi.runAllTimers();
      expect(root.classList.contains('smooth-scroll')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads Google Analytics 4', () => {
    const document = new JSDOM(landing).window.document;
    expect(document.querySelector('script[src*="gtag/js?id=G-NG6Q7F0Z9N"]')).not.toBeNull();
  });
});
