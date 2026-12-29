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

  const blogCss = readFileSync(join(landingDir, 'blog/blog.css'), 'utf8');
  const withBlogCss = (path: string) =>
    new JSDOM(
      readFileSync(join(landingDir, path), 'utf8').replace(
        '<link rel="stylesheet" href="/blog/blog.css">',
        `<style>${blogCss}</style>`
      )
    ).window.document;
  const landingIn = (language: string) => {
    const dom = new JSDOM(landing, { runScripts: 'outside-only', url: 'https://vezdepost.ru/' });
    dom.window.eval(dom.window.document.querySelector('script#landing-i18n')!.textContent || '');
    (dom.window as any).__landingI18n.applyLanguage(language);
    return dom.window.document;
  };

  // jsdom applies neither media queries nor specificity, so the cascade is resolved here
  type Rule = { selector: string; maxWidth: number; style: CSSStyleDeclaration };
  const rulesOf = (document: Document) => {
    const rules: Rule[] = [];
    const collect = (list: CSSRuleList, maxWidth: number) => {
      for (const rule of Array.from(list) as any[]) {
        if (rule.media) {
          const limit = rule.media.mediaText.match(/^\(max-width: (\d+)px\)$/);
          expect(limit, `unsupported media query: ${rule.media.mediaText}`).not.toBeNull();
          collect(rule.cssRules, Math.min(maxWidth, Number(limit[1])));
        } else if (rule.selectorText) {
          for (const selector of rule.selectorText.split(',')) rules.push({ selector: selector.trim(), maxWidth, style: rule.style });
        }
      }
    };
    for (const sheet of Array.from(document.styleSheets)) collect(sheet.cssRules, Infinity);
    return rules;
  };
  const specificity = (selector: string) =>
    (selector.match(/[.[:]/g) || []).length * 100 + (selector.match(/(^|[\s>+~])[a-z]/g) || []).length;

  const stylesOf = (element: Element, rules: Rule[], width: number, hover: boolean) => {
    const matched = rules
      .filter(({ selector, maxWidth }) => {
        const plain = hover ? selector.replace(/:hover/g, '') : selector;
        return width <= maxWidth && !/::|:focus/.test(plain) && element.matches(plain);
      })
      .sort((a, b) => specificity(a.selector) - specificity(b.selector));
    const values: Record<string, string> = {};
    for (const { style } of matched) {
      for (const name of Array.from(style)) values[name] = style.getPropertyValue(name).replace(/\s+/g, '');
    }
    return values;
  };

  const resolve = (document: Document, rules: Rule[], width: number, hover: boolean) => {
    const header = document.querySelector('header')!;
    const elements = [document.documentElement, document.body, header, ...header.querySelectorAll('*')];
    return elements.map((element, index) => {
      const values = stylesOf(element, rules, width, hover);
      // page scrolling and hiding the landing until its language is known are not header styles
      delete values['scroll-behavior'];
      delete values.visibility;
      // the logo text is filled with a gradient, its link colour is never visible
      if (element.matches('.nav-logo')) delete values.color;
      // the landing switches the language with buttons, the blog with links
      if (element.parentElement?.matches('.language-switcher')) {
        for (const name of ['border', 'background', 'font', 'cursor', 'text-decoration']) delete values[name];
      }
      const label = `${index} ${element.tagName === 'BUTTON' ? 'A' : element.tagName} ${element.textContent!.trim().slice(0, 20)}`;
      return [index < 2 ? index : label, Object.entries(values).sort()];
    });
  };

  it('styles the blog header like the landing header', () => {
    // the header CSS lives in two files; a drift moves the menu on every transition
    const documents = [new JSDOM(landing).window.document, withBlogCss('blog/index.html')];

    const [home, blog] = documents.map((document) => ({ document, rules: rulesOf(document) }));
    // both sides of every breakpoint of either file, so a moved threshold is a drift too
    const limits = [...home.rules, ...blog.rules].map((rule) => rule.maxWidth).filter(Number.isFinite);
    expect(limits.length).toBeGreaterThan(0);
    for (const width of new Set(limits.flatMap((limit) => [limit, limit + 1]))) {
      for (const hover of [false, true]) {
        expect(resolve(blog.document, blog.rules, width, hover), `${width}px${hover ? ', hover' : ''}`).toEqual(
          resolve(home.document, home.rules, width, hover)
        );
      }
    }
  });

  it.each([
    ['ru', 'blog/index.html', ['Платформы', 'Цены', 'Блог'], 'Открыть приложение', 'Открыть'],
    ['ru', `blog/${articles[0].slug}/index.html`, ['Платформы', 'Цены', 'Блог'], 'Открыть приложение', 'Открыть'],
    ['en', 'blog/en/index.html', ['Platforms', 'Pricing', 'Blog'], 'Open the app', 'Open'],
    ['en', `blog/en/${englishArticles[0].slug}/index.html`, ['Platforms', 'Pricing', 'Blog'], 'Open the app', 'Open'],
  ])('%s: the landing and %s show the menu on phones in a second row', (language, path, menu, full, short) => {
    for (const document of [landingIn(language), withBlogCss(path)]) {
      const rules = rulesOf(document);
      const styleOf = (element: Element, width: number) => stylesOf(element, rules, width, false);
      const visible = (selector: string, width: number) =>
        [...document.querySelectorAll(selector)]
          .filter((element) => {
            for (let e: Element | null = element; e && !e.matches('header'); e = e.parentElement) {
              if (styleOf(e, width).display === 'none') return false;
            }
            return true;
          })
          .map((element) => element.textContent);
      const nav = document.querySelector('header .nav')!;
      const links = document.querySelector('header .nav-links')!;

      for (const width of [320, 720]) {
        expect(visible('header .nav-links a', width), `${width}px`).toEqual(menu);
        expect(styleOf(nav, width)['flex-wrap'], `${width}px`).toBe('wrap');
        // the menu goes after the button and takes the whole row
        expect(styleOf(links, width), `${width}px`).toMatchObject({ order: '1', width: '100%' });
      }
      expect(visible('header .nav-links a', 721)).toEqual(menu);
      expect(styleOf(nav, 721)['flex-wrap']).toBeUndefined();

      // the full label needs 443px next to the logo and the language switcher
      for (const width of [320, 480]) expect(visible('header .btn span', width), `${width}px`).toEqual([short]);
      for (const width of [481, 1024]) expect(visible('header .btn span', width), `${width}px`).toEqual([full]);
      expect(document.querySelector('header .btn')!.getAttribute('aria-label')).toBe(full);
    }
  });

  it('keeps headings clear of the taller phone header when jumping to an anchor', () => {
    const scrollMargin = (document: Document, selector: string, width: number) =>
      stylesOf(document.querySelector(selector)!, rulesOf(document), width, false)['scroll-margin-top'];
    const home = new JSDOM(landing).window.document;
    const article = withBlogCss(`blog/${articles[0].slug}/index.html`);
    // the second row adds 40px to the header
    expect(scrollMargin(home, '#pricing', 720)).toBe('40px');
    expect(scrollMargin(home, '#pricing', 721)).toBeUndefined();
    expect(scrollMargin(article, '.article h2', 720)).toBe('120px');
    expect(scrollMargin(article, '.article h2', 721)).toBe('80px');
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

  describe('language of the app links', () => {
    const load = (stored: Record<string, string> = {}) => {
      const dom = new JSDOM(readFileSync(join(landingDir, 'blog/en/index.html'), 'utf8'), {
        runScripts: 'outside-only',
        url: 'https://vezdepost.ru/blog/en/',
      });
      const { window } = dom;
      for (const key of Object.keys(stored)) window.localStorage.setItem(key, stored[key]);
      window.eval(readFileSync(join(landingDir, 'blog/blog.js'), 'utf8'));
      window.document.addEventListener('click', (e) => e.preventDefault());
      return window;
    };
    const click = (window: ReturnType<typeof load>, selector: string) => {
      const link = window.document.querySelector<HTMLAnchorElement>(selector)!;
      link.click();
      return link.href;
    };
    const openApp = 'a.btn[href="https://app.vezdepost.ru"]';

    it('does not pass the language of the article', () => {
      const window = load();
      click(window, '.nav-links a[href="/#pricing"]');
      expect(click(window, openApp)).toBe('https://app.vezdepost.ru/');
      expect(window.localStorage.getItem('vezdepost-language-choice')).toBeNull();
    });

    it('passes the language chosen with RU / EN on the landing or here', () => {
      const window = load({ 'vezdepost-language-choice': 'ru' });
      expect(click(window, openApp)).toBe('https://app.vezdepost.ru/?lang=ru');
      click(window, '.language-switcher a[hreflang="en"]');
      expect(click(window, 'a[href^="https://app.vezdepost.ru"]')).toBe('https://app.vezdepost.ru/?lang=en');
    });

    it('ignores an unknown stored value and links to other sites', () => {
      expect(click(load({ 'vezdepost-language-choice': 'xx' }), openApp)).toBe('https://app.vezdepost.ru/');
      const window = load({ 'vezdepost-language-choice': 'en' });
      const link = window.document.querySelector<HTMLAnchorElement>(openApp)!;
      link.href = 'https://app.vezdepost.ru.evil.com/';
      link.click();
      expect(link.href).toBe('https://app.vezdepost.ru.evil.com/');
    });

    it('leaves the links working when storage is unavailable', () => {
      const window = load();
      Object.defineProperty(window, 'localStorage', {
        get: () => {
          throw new Error('storage unavailable');
        },
      });
      click(window, '.language-switcher a[hreflang="ru"]');
      expect(click(window, openApp)).toBe('https://app.vezdepost.ru/');
    });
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
