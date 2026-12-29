#!/usr/bin/env node
// Сборщик блога vezdepost.ru. Без зависимостей: читает статьи из
// deploy/blog/articles/*.html (русские) и articles/en/*.html (переводы; поле
// translationOf — slug русской статьи) (JSON-метаданные в первом комментарии + тело
// статьи), пишет готовые страницы в deploy/landing/blog/ и обновляет
// deploy/landing/sitemap.xml. Исходники лежат вне deploy/landing, поэтому
// Caddy их не раздаёт.
//
//   node deploy/blog/build.mjs          — собрать
//   node deploy/blog/build.mjs --check  — проверить, что сборка актуальна

import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = 'https://vezdepost.ru';
const AUTHOR_URL = 'https://t.me/FedrBodr';
const OG_IMAGE = `${SITE}/assets/vezdepost-og.png`;
// Public seller requisites. The address is the city only, never a street.
const LEGAL_CONTACTS = '<a href="tel:+79265803341">+7 (926) 580-33-41</a> · <a href="https://t.me/FedrBodr">Telegram @FedrBodr</a>';

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Всё, что различается между русским и английским блогом. Меню — копия меню
// лендинга на том же языке (сверяет build.spec.ts).
const LOCALES = {
  ru: {
    base: '/blog/',
    ogLocale: 'ru_RU',
    author: 'Дмитрий Федоренко',
    menu: { preview: 'Скриншоты', steps: 'Как начать', platforms: 'Платформы', pricing: 'Цены', faq: 'FAQ', services: 'Услуги', blog: 'Блог' },
    homeLabel: 'Vezdepost — на главную',
    menuLabel: 'Разделы сайта',
    languageLabel: 'Язык',
    openApp: 'Открыть приложение',
    openAppShort: 'Открыть',
    footerAbout: 'Vezdepost — открытый планировщик постов для Telegram, MAX, VK и 30+ платформ. Форк <a href="https://github.com/gitroomhq/postiz-app">Postiz</a> (AGPL-3.0), исходный код — <a href="https://github.com/FedrBodr/vezdepost">github.com/FedrBodr/vezdepost</a>.',
    footerLinks: { home: 'Главная', privacy: 'Политика конфиденциальности', terms: 'Публичная оферта', contact: 'Написать автору' },
    legal: `ИП Федоренко Дмитрий Александрович · ИНН 772373964340 · ОГРНИП 326774600702237<br>г. Москва · ${LEGAL_CONTACTS}`,
    ctaLabel: 'Попробовать Vezdepost',
    ctaTitle: 'Один пост — сразу в Telegram, MAX и VK',
    ctaText: 'Vezdepost публикует по расписанию во все подключённые каналы из одного окна. Сейчас бесплатно, код открыт.',
    ctaButton: 'Запланировать первый пост',
    updated: 'обновлено',
    minutes: 'мин',
    read: 'чтения',
    toc: 'Содержание',
    related: 'Читайте также',
    breadcrumbs: 'Навигационная цепочка',
    blogTitle: 'Блог Vezdepost — отложенный постинг в Telegram, MAX и VK',
    blogDescription: 'Практические гайды: как планировать посты в Telegram, MAX и VK, вести каналы на нескольких площадках и не делать одну работу трижды.',
    blogName: 'Блог Vezdepost',
    blogHeading: 'Блог <span class="grad-text">Vezdepost</span>',
    blogLead: 'Гайды по отложенному постингу и кросспостингу в Telegram, MAX и VK — коротко, по шагам и без воды.',
    formatDate: (y, m, d) => `${d} ${MONTHS[m - 1]} ${y}`,
  },
  en: {
    base: '/blog/en/',
    ogLocale: 'en_US',
    author: 'Dmitry Fedorenko',
    menu: { preview: 'Screenshots', steps: 'How to get started', platforms: 'Platforms', pricing: 'Pricing', faq: 'FAQ', services: 'Services', blog: 'Blog' },
    homeLabel: 'Vezdepost home page',
    menuLabel: 'Site sections',
    languageLabel: 'Language',
    openApp: 'Open the app',
    openAppShort: 'Open',
    footerAbout: 'Vezdepost is an open-source post scheduler for Telegram, MAX, VK, and 30+ platforms. A fork of <a href="https://github.com/gitroomhq/postiz-app">Postiz</a> (AGPL-3.0); source code: <a href="https://github.com/FedrBodr/vezdepost">github.com/FedrBodr/vezdepost</a>.',
    footerLinks: { home: 'Home', privacy: 'Privacy Policy', terms: 'Public Offer', contact: 'Message the author' },
    legal: `Sole proprietor D. A. Fedorenko · INN 772373964340 · OGRNIP 326774600702237<br>Moscow · ${LEGAL_CONTACTS}`,
    ctaLabel: 'Try Vezdepost',
    ctaTitle: 'One post, straight to Telegram, MAX, and VK',
    ctaText: 'Vezdepost publishes on schedule to all your connected channels from one place. Free for now, open source.',
    ctaButton: 'Schedule your first post',
    updated: 'updated',
    minutes: 'min',
    read: 'read',
    toc: 'Contents',
    related: 'Read next',
    breadcrumbs: 'Breadcrumbs',
    blogTitle: 'Vezdepost blog: scheduling posts in Telegram, MAX, and VK',
    blogDescription: 'Practical guides to scheduling posts in Telegram, MAX, and VK, running channels on several platforms, and not doing the same work three times.',
    blogName: 'Vezdepost blog',
    blogHeading: '<span class="grad-text">Vezdepost</span> blog',
    blogLead: 'Short step-by-step guides to scheduling and cross-posting in Telegram, MAX, and VK.',
    formatDate: (y, m, d) => `${MONTHS_EN[m - 1]} ${d}, ${y}`,
  },
};

const here = dirname(fileURLToPath(import.meta.url));
const articlesDir = join(here, 'articles');
const landingDir = join(here, '..', 'landing');
const sitemapPath = join(landingDir, 'sitemap.xml');

const REQUIRED = ['title', 'h1', 'description', 'published', 'updated', 'lead', 'card'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const stripTags = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const formatDate = (iso, t) => t.formatDate(...iso.split('-').map(Number));

// JSON внутри <script> не должен содержать «</» — экранируем «<».
const jsonLd = (data) => JSON.stringify(data, null, 2).replace(/</g, '\\u003c');

export const parseArticle = (slug, source) => {
  const match = source.match(/^\s*<!--([\s\S]*?)-->\s*([\s\S]*)$/);
  if (!match) throw new Error(`${slug}: нет блока метаданных <!-- {...} -->`);
  let meta;
  try {
    meta = JSON.parse(match[1]);
  } catch (error) {
    throw new Error(`${slug}: метаданные не JSON — ${error.message}`);
  }
  for (const key of REQUIRED) {
    if (!meta[key]) throw new Error(`${slug}: не заполнено поле «${key}»`);
  }
  for (const key of ['published', 'updated']) {
    if (!DATE_RE.test(meta[key])) throw new Error(`${slug}: ${key} должен быть YYYY-MM-DD`);
  }
  if (meta.updated < meta.published) throw new Error(`${slug}: updated раньше published`);
  const body = match[2].trim();
  const toc = [...body.matchAll(/<h2 id="([a-z0-9-]+)">([\s\S]*?)<\/h2>/g)].map((m) => ({
    id: m[1],
    text: stripTags(m[2]),
  }));
  const h2Count = (body.match(/<h2[\s>]/g) || []).length;
  if (h2Count !== toc.length) throw new Error(`${slug}: у каждого <h2> должен быть id из [a-z0-9-]`);
  if (/<h1[\s>]/.test(body)) throw new Error(`${slug}: <h1> собирается из метаданных, в теле его быть не должно`);
  const words = stripTags(body).split(' ').length;
  return { slug, ...meta, related: meta.related || [], body, toc, minutes: Math.max(1, Math.round(words / 180)) };
};

export const loadArticles = (lang = 'ru') => {
  const { base } = LOCALES[lang];
  const dir = lang === 'ru' ? articlesDir : join(articlesDir, lang);
  const articles = readdirSync(dir)
    .filter((name) => name.endsWith('.html'))
    .map((name) => {
      const slug = name.replace(/\.html$/, '');
      if (!SLUG_RE.test(slug)) throw new Error(`${name}: slug только из латиницы, цифр и дефисов`);
      return { ...parseArticle(slug, readFileSync(join(dir, name), 'utf8')), lang, path: `${base}${slug}/` };
    })
    // новые сверху; при одной дате — по необязательному полю order, затем по slug
    .sort((a, b) =>
      b.published.localeCompare(a.published) || (a.order ?? 99) - (b.order ?? 99) || a.slug.localeCompare(b.slug)
    );
  const slugs = new Set(articles.map((a) => a.slug));
  for (const article of articles) {
    for (const rel of article.related) {
      if (!slugs.has(rel)) throw new Error(`${article.slug}: related ссылается на несуществующую статью «${rel}»`);
    }
    for (const m of article.body.matchAll(/href="(\/blog\/[^"#]*)/g)) {
      const linked = m[1].startsWith(base) ? m[1].slice(base.length).replace(/\/$/, '') : '';
      if (!slugs.has(linked)) throw new Error(`${article.slug}: ссылка на несуществующую статью ${m[1]}`);
    }
  }
  return articles;
};

const GTM_HEAD = `<!-- Google Tag Manager -->
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','dataLayer','GTM-5JNQTLP2');</script>
<!-- End Google Tag Manager -->
<!-- Google Analytics 4 -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-NG6Q7F0Z9N"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}
gtag('js',new Date());gtag('config','G-NG6Q7F0Z9N');</script>
<!-- End Google Analytics 4 -->`;

const GTM_BODY = `<!-- Google Tag Manager (noscript) -->
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-5JNQTLP2"
height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>
<!-- End Google Tag Manager (noscript) -->`;

// paths — адрес этой же страницы на каждом языке: для hreflang и переключателя.
const head = ({ lang, paths, title, description, url, ogType, ld, extra = '' }) => {
  const t = LOCALES[lang];
  const languageLink = (code, label) =>
    `<a href="${paths[code]}" hreflang="${code}"${code === lang ? ' aria-current="true"' : ''} aria-label="${label}">${code.toUpperCase()}</a>`;
  return `<!doctype html>
<html lang="${lang}">
<head>
${GTM_HEAD}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="ru" href="${SITE}${paths.ru}">
<link rel="alternate" hreflang="en" href="${SITE}${paths.en}">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="192x192" href="/assets/favicon-192.png">
<link rel="icon" type="image/png" sizes="120x120" href="/assets/favicon-120.png">
<link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:type" content="${ogType}">
<meta property="og:url" content="${url}">
<meta property="og:site_name" content="Vezdepost">
<meta property="og:locale" content="${t.ogLocale}">
<meta property="og:image" content="${OG_IMAGE}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${OG_IMAGE}">
${extra}<link rel="stylesheet" href="/blog/blog.css">
<script type="application/ld+json">
${jsonLd(ld)}
</script>
</head>
<body>
${GTM_BODY}

<header class="site-header">
  <div class="wrap nav">
    <a class="nav-logo" href="/" aria-label="${t.homeLabel}">
      <img src="/assets/vezdepost-logo.png" alt="" width="28" height="28">
      <span class="grad-text">Vezdepost</span>
    </a>
    <nav class="nav-links" aria-label="${t.menuLabel}">
      <a class="nav-wide" href="/#preview">${t.menu.preview}</a>
      <a class="nav-wide" href="/#steps">${t.menu.steps}</a>
      <a href="/#platforms">${t.menu.platforms}</a>
      <a href="/#pricing">${t.menu.pricing}</a>
      <a class="nav-wide" href="/#faq">${t.menu.faq}</a>
      <a class="nav-wide" href="/#services">${t.menu.services}</a>
      <a href="${t.base}">${t.menu.blog}</a>
    </nav>
    <div class="language-switcher" role="group" aria-label="${t.languageLabel}">
      ${languageLink('ru', 'Русский')}
      <span aria-hidden="true">/</span>
      ${languageLink('en', 'English')}
    </div>
    <a class="btn btn-primary btn-small" href="https://app.vezdepost.ru" aria-label="${t.openApp}"><span class="nav-cta-full">${t.openApp}</span><span class="nav-cta-short">${t.openAppShort}</span></a>
  </div>
</header>
`;
};

const footer = (t) => `
<footer class="site-footer">
  <div class="wrap">
    <p>${t.footerAbout}</p>
    <p><a href="/">${t.footerLinks.home}</a> · <a href="${t.base}">${t.menu.blog}</a> · <a href="/privacy">${t.footerLinks.privacy}</a> · <a href="/terms/">${t.footerLinks.terms}</a> · <a href="https://t.me/FedrBodr">${t.footerLinks.contact}</a></p>
    <p>${t.legal}</p>
  </div>
</footer>

<script src="/blog/blog.js" defer></script>
</body>
</html>
`;

const cta = (t) => `
<aside class="cta" aria-label="${t.ctaLabel}">
  <p class="cta-title">${t.ctaTitle}</p>
  <p>${t.ctaText}</p>
  <a class="btn btn-primary" href="https://app.vezdepost.ru">${t.ctaButton}</a>
</aside>
`;

export const renderArticle = (article, bySlug, paths) => {
  const t = LOCALES[article.lang];
  const url = `${SITE}${article.path}`;
  const ld = [
    {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: article.h1,
      description: article.description,
      datePublished: article.published,
      dateModified: article.updated,
      inLanguage: article.lang,
      mainEntityOfPage: url,
      image: OG_IMAGE,
      author: { '@type': 'Person', name: t.author, url: AUTHOR_URL },
      publisher: { '@type': 'Organization', name: 'Vezdepost', url: `${SITE}/`, logo: { '@type': 'ImageObject', url: `${SITE}/assets/vezdepost-logo.png` } },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Vezdepost', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: t.menu.blog, item: `${SITE}${t.base}` },
        { '@type': 'ListItem', position: 3, name: article.h1, item: url },
      ],
    },
  ];
  const extra = `<meta property="article:published_time" content="${article.published}">
<meta property="article:modified_time" content="${article.updated}">
`;
  const dates =
    article.updated === article.published
      ? `<time datetime="${article.published}">${formatDate(article.published, t)}</time>`
      : `${t.updated} <time datetime="${article.updated}">${formatDate(article.updated, t)}</time>`;
  const toc = article.toc.length
    ? `<nav class="toc" aria-label="${t.toc}">
  <p class="toc-title">${t.toc}</p>
  <ol>
${article.toc.map((item) => `    <li><a href="#${item.id}">${escapeHtml(item.text)}</a></li>`).join('\n')}
  </ol>
</nav>
`
    : '';
  const related = article.related.length
    ? `<section class="related" aria-label="${t.related}">
  <h2 class="related-title">${t.related}</h2>
  <ul class="cards">
${article.related.map((slug) => card(bySlug.get(slug))).join('\n')}
  </ul>
</section>
`
    : '';
  return `${head({ lang: article.lang, paths, title: article.title, description: article.description, url, ogType: 'article', ld, extra })}
<main class="wrap article-wrap">
  <nav class="breadcrumbs" aria-label="${t.breadcrumbs}"><a href="/">Vezdepost</a> <span aria-hidden="true">/</span> <a href="${t.base}">${t.menu.blog}</a></nav>
  <article class="article">
    <h1>${escapeHtml(article.h1)}</h1>
    <p class="meta">${escapeHtml(t.author)} · ${dates} · ${article.minutes} ${t.minutes} ${t.read}</p>
    <p class="lead">${article.lead}</p>
${toc}
${article.body}
${cta(t)}
  </article>
${related}</main>
${footer(t)}`;
};

const card = (article) => `    <li class="card">
      <a href="${article.path}">
        <span class="card-title">${escapeHtml(article.h1)}</span>
        <span class="card-text">${escapeHtml(article.card)}</span>
        <span class="card-meta">${formatDate(article.updated, LOCALES[article.lang])} · ${article.minutes} ${LOCALES[article.lang].minutes}</span>
      </a>
    </li>`;

export const renderIndex = (articles, lang = 'ru') => {
  const t = LOCALES[lang];
  const url = `${SITE}${t.base}`;
  const paths = { ru: LOCALES.ru.base, en: LOCALES.en.base };
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Blog',
    name: t.blogName,
    url,
    inLanguage: lang,
    publisher: { '@type': 'Organization', name: 'Vezdepost', url: `${SITE}/` },
    blogPost: articles.map((a) => ({
      '@type': 'BlogPosting',
      headline: a.h1,
      url: `${SITE}${a.path}`,
      datePublished: a.published,
      dateModified: a.updated,
    })),
  };
  return `${head({ lang, paths, title: t.blogTitle, description: t.blogDescription, url, ogType: 'website', ld })}
<main class="wrap">
  <section class="blog-hero">
    <h1>${t.blogHeading}</h1>
    <p>${t.blogLead}</p>
  </section>
  <ul class="cards cards-index">
${articles.map(card).join('\n')}
  </ul>
${cta(t)}</main>
${footer(t)}`;
};

export const renderSitemap = (currentSitemap, articles) => {
  const kept = [...currentSitemap.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*(?:<lastmod>([^<]+)<\/lastmod>\s*)?<\/url>/g)]
    .map((m) => ({ loc: m[1], lastmod: m[2] }))
    .filter((entry) => !entry.loc.startsWith(`${SITE}/blog/`));
  const newest = (list) => list.reduce((max, a) => (a.updated > max ? a.updated : max), '0000-00-00');
  const blog = Object.entries(LOCALES).flatMap(([lang, t]) => {
    const list = articles.filter((a) => a.lang === lang);
    return list.length ? [{ loc: `${SITE}${t.base}`, lastmod: newest(list) }, ...list.map((a) => ({ loc: `${SITE}${a.path}`, lastmod: a.updated }))] : [];
  });
  const entries = [...kept, ...blog];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map((e) => `  <url>\n    <loc>${e.loc}</loc>\n${e.lastmod ? `    <lastmod>${e.lastmod}</lastmod>\n` : ''}  </url>`)
  .join('\n')}
</urlset>
`;
};

export const buildOutputs = () => {
  const ru = loadArticles('ru');
  const en = loadArticles('en');
  // У каждой русской статьи ровно один перевод: иначе переключатель языка вёл бы в 404.
  const pairs = new Map(ru.map((a) => [a.slug, { ru: a.path }]));
  for (const article of en) {
    const pair = pairs.get(article.translationOf);
    if (!pair || pair.en) throw new Error(`en/${article.slug}: translationOf «${article.translationOf}» — нет такой статьи или она уже переведена`);
    pair.en = article.path;
  }
  for (const [slug, pair] of pairs) {
    if (!pair.en) throw new Error(`${slug}: нет перевода в articles/en (поле translationOf)`);
  }
  const outputs = new Map();
  for (const [lang, articles] of [['ru', ru], ['en', en]]) {
    const bySlug = new Map(articles.map((a) => [a.slug, a]));
    outputs.set(join(landingDir, LOCALES[lang].base, 'index.html'), renderIndex(articles, lang));
    for (const article of articles) {
      outputs.set(join(landingDir, article.path, 'index.html'), renderArticle(article, bySlug, pairs.get(article.translationOf || article.slug)));
    }
  }
  outputs.set(sitemapPath, renderSitemap(readFileSync(sitemapPath, 'utf8'), [...ru, ...en]));
  return outputs;
};

const main = () => {
  const check = process.argv.includes('--check');
  const outputs = buildOutputs();
  const stale = [];
  for (const [path, content] of outputs) {
    const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
    if (current === content) continue;
    if (check) {
      stale.push(path);
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      console.log(`записан ${path}`);
    }
  }
  if (check && stale.length) {
    console.error(`Блог не пересобран, запустите node deploy/blog/build.mjs:\n${stale.join('\n')}`);
    process.exit(1);
  }
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
