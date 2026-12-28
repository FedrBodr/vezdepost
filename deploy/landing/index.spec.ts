import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

const landingHtml = readFileSync(
  join(process.cwd(), 'deploy/landing/index.html'),
  'utf8'
);
const privacyHtml = readFileSync(
  join(process.cwd(), 'deploy/landing/privacy/index.html'),
  'utf8'
);
const termsHtml = readFileSync(
  join(process.cwd(), 'deploy/landing/terms/index.html'),
  'utf8'
);

// Public seller requisites. Footers show the region and town only; the full
// correspondence address appears in the offer and nowhere else.
const LEGAL_ADDRESS = {
  ru: 'Кировская область, г. Яранск',
  en: 'Yaransk, Kirov Region',
};
const LEGAL_FOOTER = {
  ru: `ИП Рокина Татьяна Сергеевна · ИНН 433903178209 · ОГРНИП 326430000074285<br>${LEGAL_ADDRESS.ru} · <a href="tel:+79963620514">+7 (996) 362-05-14</a> · <a href="https://t.me/Tatasi3D">Telegram @Tatasi3D</a>`,
  en: `Sole proprietor T. S. Rokina · INN 433903178209 · OGRNIP 326430000074285<br>${LEGAL_ADDRESS.en} · <a href="tel:+79963620514">+7 (996) 362-05-14</a> · <a href="https://t.me/Tatasi3D">Telegram @Tatasi3D</a>`,
};
// Pending from the owner. Put the real address here first: the tests then list
// every place in the offer that still shows the placeholder.
const CORRESPONDENCE_ADDRESS = {
  ru: '[адрес для корреспонденции]',
  en: '[correspondence address]',
};
// Where buyers send claims and questions.
const MAX_BOT_URL = 'https://max.ru/id772373964340_bot';
const CLAIM_CONTACTS = [
  'https://t.me/FedrBodr',
  'tel:+79963620514',
  MAX_BOT_URL,
  'mailto:fedrbodr@gmail.com',
];
const PREVIOUS_REQUISITES = [
  'Федоренко',
  'Fedorenko',
  '772373964340',
  '326774600702237',
  '79265803341',
  'Люблинская',
  'Lyublinskaya',
];

const publicPages = (): Record<string, string> => {
  const pages: Record<string, string> = {
    'index.html': landingHtml,
    'privacy/index.html': privacyHtml,
    'terms/index.html': termsHtml,
  };
  const landingDir = join(process.cwd(), 'deploy/landing');
  for (const file of readdirSync(join(landingDir, 'blog'), { recursive: true, encoding: 'utf8' })) {
    if (file.endsWith('index.html')) {
      pages[`blog/${file}`] = readFileSync(join(landingDir, 'blog', file), 'utf8');
    }
  }
  return pages;
};

type LandingOptions = {
  locale?: string;
  storedLanguage?: string;
  storageThrows?: boolean;
  ym?: ReturnType<typeof vi.fn>;
};

const createLanding = (options: LandingOptions = {}) => {
  const dom = new JSDOM(landingHtml, {
    runScripts: 'outside-only',
    url: 'https://vezdepost.ru/',
  });
  const { window } = dom;

  Object.defineProperty(window.navigator, 'languages', {
    configurable: true,
    value: options.locale ? [options.locale] : [],
  });
  Object.defineProperty(window.navigator, 'language', {
    configurable: true,
    value: options.locale || '',
  });

  if (options.storageThrows) {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('storage unavailable');
      },
    });
  } else if (options.storedLanguage !== undefined) {
    window.localStorage.setItem('vezdepost-language', options.storedLanguage);
  }

  if (options.ym) window.ym = options.ym as never;

  const script = window.document.querySelector<HTMLScriptElement>(
    'script#landing-i18n'
  );
  expect(script).not.toBeNull();
  window.eval(script!.textContent || '');

  return { dom, window, document: window.document };
};

const createLegalPage = (
  html: string,
  url: string,
  scriptId: string,
  options: LandingOptions = {}
) => {
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    url,
  });
  const { window } = dom;

  Object.defineProperty(window.navigator, 'languages', {
    configurable: true,
    value: options.locale ? [options.locale] : [],
  });
  Object.defineProperty(window.navigator, 'language', {
    configurable: true,
    value: options.locale || '',
  });

  if (options.storageThrows) {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('storage unavailable');
      },
    });
  } else if (options.storedLanguage !== undefined) {
    window.localStorage.setItem('vezdepost-language', options.storedLanguage);
  }

  const script = window.document.querySelector<HTMLScriptElement>(
    `script#${scriptId}`
  );
  expect(script).not.toBeNull();
  window.eval(script!.textContent || '');

  return { dom, window, document: window.document };
};

const createPrivacy = (options: LandingOptions = {}) =>
  createLegalPage(
    privacyHtml,
    'https://vezdepost.ru/privacy/',
    'privacy-i18n',
    options
  );

const createTerms = (options: LandingOptions = {}) =>
  createLegalPage(
    termsHtml,
    'https://vezdepost.ru/terms/',
    'terms-i18n',
    options
  );

describe('landing locale detection', () => {
  it.each(['ru', 'ru-RU', 'ru-KZ', 'RU_ru'])(
    'selects Russian for language locale %s',
    (locale) => {
      const { window } = createLanding({ locale });
      expect(window.__landingI18n.getCurrentLanguage()).toBe('ru');
    }
  );

  it.each(['en-RU', 'be-BY', 'kk-KZ', 'ky-KG'])(
    'selects Russian for conservative region locale %s',
    (locale) => {
      const { window } = createLanding({ locale });
      expect(window.__landingI18n.getCurrentLanguage()).toBe('ru');
    }
  );

  it.each(['en-US', 'de-DE', 'uk-UA', 'uz-UZ', '', 'not_a_locale'])(
    'selects English for other or invalid locale %s',
    (locale) => {
      const { window } = createLanding({ locale });
      expect(window.__landingI18n.getCurrentLanguage()).toBe('en');
    }
  );

  it.each(['ru', 'en'] as const)(
    'gives stored %s preference priority over locale',
    (storedLanguage) => {
      const locale = storedLanguage === 'ru' ? 'en-US' : 'ru-RU';
      const { window } = createLanding({ locale, storedLanguage });
      expect(window.__landingI18n.getCurrentLanguage()).toBe(storedLanguage);
    }
  );

  it('ignores an invalid stored value', () => {
    const { window } = createLanding({
      locale: 'en-US',
      storedLanguage: 'fr',
    });
    expect(window.__landingI18n.getCurrentLanguage()).toBe('en');
  });

  it('still initializes and reveals the page when storage throws', () => {
    const { document, window } = createLanding({
      locale: 'ru-RU',
      storageThrows: true,
    });
    expect(window.__landingI18n.getCurrentLanguage()).toBe('ru');
    expect(document.documentElement.classList).not.toContain('i18n-pending');
  });
});

describe('landing translations', () => {
  it('has matching, non-empty Russian and English dictionaries', () => {
    const { window } = createLanding();
    const { ru, en } = window.__landingI18n.translations;
    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(en).length).toBeGreaterThan(70);
    expect(Object.values(ru).every(Boolean)).toBe(true);
    expect(Object.values(en).every(Boolean)).toBe(true);
  });

  it('binds every translation key used by the document in both dictionaries', () => {
    const { document, window } = createLanding();
    const boundKeys = Array.from(
      document.querySelectorAll(
        '[data-i18n], [data-i18n-html], [data-i18n-content], [data-i18n-aria-label]'
      )
    ).flatMap((element) =>
      [
        element.getAttribute('data-i18n'),
        element.getAttribute('data-i18n-html'),
        element.getAttribute('data-i18n-content'),
        element.getAttribute('data-i18n-aria-label'),
      ].filter((key): key is string => Boolean(key))
    );

    for (const key of boundKeys) {
      expect(
        window.__landingI18n.translations.ru[key],
        `ru.${key}`
      ).toBeTruthy();
      expect(
        window.__landingI18n.translations.en[key],
        `en.${key}`
      ).toBeTruthy();
    }
  });

  it.each([
    ['ru', 'Как начать', 'Сколько это стоит', 'Частые вопросы'],
    [
      'en',
      'How to get started',
      'How much does it cost?',
      'Frequently asked questions',
    ],
  ] as const)(
    'renders complete %s section copy',
    (language, steps, pricing, faq) => {
      const { document, window } = createLanding({ locale: 'en-US' });
      window.__landingI18n.applyLanguage(language);
      expect(document.querySelector('#steps h2')?.textContent).toBe(steps);
      expect(document.querySelector('#pricing h2')?.textContent).toBe(pricing);
      expect(document.querySelector('#faq h2')?.textContent).toBe(faq);
      expect(document.querySelector('#services h2')?.textContent).toContain(
        language === 'ru' ? 'на ваших серверах' : 'on your own servers'
      );
    }
  );

  it('updates document and Open Graph metadata in English', () => {
    const { document } = createLanding({ locale: 'en-US' });
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe(
      'Vezdepost — social media and messenger post scheduler'
    );
    expect(
      document
        .querySelector('meta[name="description"]')
        ?.getAttribute('content')
    ).toContain('open-source publishing scheduler');
    expect(
      document
        .querySelector('meta[property="og:title"]')
        ?.getAttribute('content')
    ).toBe('Vezdepost — social media and messenger post scheduler');
    expect(
      document
        .querySelector('meta[property="og:description"]')
        ?.getAttribute('content')
    ).toContain('Schedule and publish posts');
  });

  it('updates the calendar accessibility label and examples', () => {
    const { document } = createLanding({ locale: 'en-US' });
    expect(
      document.querySelector('.window')?.getAttribute('aria-label')
    ).toContain('Vezdepost interface preview');
    expect(document.querySelector('.window-title')?.textContent).toContain(
      'calendar'
    );
    expect(document.querySelector('.dow')?.textContent).toBe('Mon');
    expect(document.querySelector('.post small')?.textContent).toContain(
      'release announcement'
    );
  });
});

describe('landing language switcher', () => {
  it('shows both language buttons with the active state', () => {
    const { document } = createLanding({ locale: 'en-US' });
    expect(
      document
        .querySelector('[data-language="en"]')
        ?.getAttribute('aria-pressed')
    ).toBe('true');
    expect(
      document
        .querySelector('[data-language="ru"]')
        ?.getAttribute('aria-pressed')
    ).toBe('false');
  });

  it('switches immediately and persists a manual choice', () => {
    const { document, window } = createLanding({ locale: 'en-US' });
    document.querySelector<HTMLButtonElement>('[data-language="ru"]')!.click();
    expect(window.__landingI18n.getCurrentLanguage()).toBe('ru');
    expect(document.documentElement.lang).toBe('ru');
    expect(document.querySelector('#steps h2')?.textContent).toBe('Как начать');
    expect(window.localStorage.getItem('vezdepost-language')).toBe('ru');
  });

  it('keeps switching usable when persistence throws', () => {
    const { document, window } = createLanding({
      locale: 'en-US',
      storageThrows: true,
    });
    document.querySelector<HTMLButtonElement>('[data-language="ru"]')!.click();
    expect(window.__landingI18n.getCurrentLanguage()).toBe('ru');
    expect(document.documentElement.lang).toBe('ru');
  });

  it('sends the language_switch goal with the selected language', () => {
    const ym = vi.fn();
    const { document } = createLanding({ locale: 'en-US', ym });
    document.querySelector<HTMLButtonElement>('[data-language="ru"]')!.click();
    expect(ym).toHaveBeenCalledWith(110559699, 'reachGoal', 'language_switch', {
      language: 'ru',
    });
  });

  it('does not require Metrica to switch', () => {
    const { document, window } = createLanding({ locale: 'ru-RU' });
    document.querySelector<HTMLButtonElement>('[data-language="en"]')!.click();
    expect(window.__landingI18n.getCurrentLanguage()).toBe('en');
  });

  it('preserves existing CTA goal routing', () => {
    expect(landingHtml).toContain("'cta_app_click'");
    expect(landingHtml).toContain("'github_click'");
    expect(landingHtml).toContain("'services_click'");
    expect(landingHtml).toContain("'tg_footer_click'");
  });
});

describe('landing brand assets', () => {
  it('publishes the supplied logo unchanged and a LinkedIn-sized social card', async () => {
    const source = join(process.cwd(), 'apps/frontend/public/vezdepost.png');
    const logo = join(
      process.cwd(),
      'deploy/landing/assets/vezdepost-logo.png'
    );
    const social = join(
      process.cwd(),
      'deploy/landing/assets/vezdepost-og.png'
    );

    expect(existsSync(logo)).toBe(true);
    expect(existsSync(social)).toBe(true);
    expect(readFileSync(logo)).toEqual(readFileSync(source));
    await expect(sharp(logo).metadata()).resolves.toMatchObject({
      format: 'png',
      width: 1254,
      height: 1254,
    });
    await expect(sharp(social).metadata()).resolves.toMatchObject({
      format: 'png',
      width: 1200,
      height: 630,
    });
  });
});

describe('landing brand integration', () => {
  it('links to the public privacy policy from the footer', () => {
    const { document } = createLanding({ locale: 'ru-RU' });

    expect(
      document.querySelector<HTMLAnchorElement>('footer a[href="/privacy"]')
        ?.textContent
    ).toBe('Политика конфиденциальности');
  });

  it('exposes complete social preview and icon metadata', () => {
    const { document } = createLanding({ locale: 'ru-RU' });

    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    ).toBe('https://vezdepost.ru/');
    expect(
      document.querySelector('link[rel="icon"]')?.getAttribute('href')
    ).toBe('/favicon.ico');
    expect(
      document
        .querySelector('link[rel="icon"][sizes="192x192"]')
        ?.getAttribute('href')
    ).toBe('/assets/favicon-192.png');
    expect(
      document
        .querySelector('link[rel="icon"][sizes="120x120"]')
        ?.getAttribute('href')
    ).toBe('/assets/favicon-120.png');
    expect(
      document
        .querySelector('link[rel="apple-touch-icon"]')
        ?.getAttribute('href')
    ).toBe('/assets/apple-touch-icon.png');
    for (const icon of [
      'deploy/landing/favicon.ico',
      'deploy/landing/assets/favicon-192.png',
      'deploy/landing/assets/favicon-120.png',
      'deploy/landing/assets/apple-touch-icon.png',
    ]) {
      expect(existsSync(join(process.cwd(), icon))).toBe(true);
    }
    expect(
      document
        .querySelector('meta[property="og:image"]')
        ?.getAttribute('content')
    ).toBe('https://vezdepost.ru/assets/vezdepost-og.png');
    expect(
      document
        .querySelector('meta[property="og:image:secure_url"]')
        ?.getAttribute('content')
    ).toBe('https://vezdepost.ru/assets/vezdepost-og.png');
    expect(
      document
        .querySelector('meta[property="og:image:width"]')
        ?.getAttribute('content')
    ).toBe('1200');
    expect(
      document
        .querySelector('meta[property="og:image:height"]')
        ?.getAttribute('content')
    ).toBe('630');
    expect(
      document
        .querySelector('meta[property="og:image:type"]')
        ?.getAttribute('content')
    ).toBe('image/png');
    expect(
      document
        .querySelector('meta[property="og:image:alt"]')
        ?.getAttribute('content')
    ).toBe('Vezdepost — один пост для 30+ платформ');
    expect(
      document
        .querySelector('meta[name="twitter:card"]')
        ?.getAttribute('content')
    ).toBe('summary_large_image');
    expect(
      document
        .querySelector('meta[name="twitter:image"]')
        ?.getAttribute('content')
    ).toBe('https://vezdepost.ru/assets/vezdepost-og.png');
    expect(
      document
        .querySelector('meta[name="twitter:image:alt"]')
        ?.getAttribute('content')
    ).toBe('Vezdepost — один пост для 30+ платформ');
  });

  it('uses intrinsic, decorative logos in the navigation and hero', () => {
    const { document } = createLanding();
    const navLogo = document.querySelector<HTMLImageElement>('.nav-logo img');
    const heroLogo = document.querySelector<HTMLImageElement>('.hero-logo');

    expect(navLogo?.getAttribute('src')).toBe('/assets/vezdepost-logo.png');
    expect(navLogo?.getAttribute('width')).toBe('28');
    expect(navLogo?.getAttribute('height')).toBe('28');
    expect(navLogo?.getAttribute('alt')).toBe('');
    expect(heroLogo?.getAttribute('src')).toBe('/assets/vezdepost-logo.png');
    expect(heroLogo?.getAttribute('width')).toBe('112');
    expect(heroLogo?.getAttribute('height')).toBe('112');
    expect(heroLogo?.getAttribute('alt')).toBe('');
  });
});

describe('privacy policy', () => {
  it('has matching, non-empty Russian and English dictionaries', () => {
    const { window } = createPrivacy();
    const { ru, en } = window.__privacyI18n.translations;

    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(en).length).toBeGreaterThan(30);
    expect(Object.values(ru).every(Boolean)).toBe(true);
    expect(Object.values(en).every(Boolean)).toBe(true);
  });

  it('binds every policy translation key in both dictionaries', () => {
    const { document, window } = createPrivacy();
    const boundKeys = Array.from(
      document.querySelectorAll(
        '[data-i18n], [data-i18n-html], [data-i18n-content], [data-i18n-aria-label]'
      )
    ).flatMap((element) =>
      [
        element.getAttribute('data-i18n'),
        element.getAttribute('data-i18n-html'),
        element.getAttribute('data-i18n-content'),
        element.getAttribute('data-i18n-aria-label'),
      ].filter((key): key is string => Boolean(key))
    );

    expect(boundKeys.length).toBeGreaterThan(30);
    for (const key of boundKeys) {
      expect(window.__privacyI18n.translations.ru[key], `ru.${key}`).toBeTruthy();
      expect(window.__privacyI18n.translations.en[key], `en.${key}`).toBeTruthy();
    }
  });

  it.each([
    ['ru-RU', 'ru'],
    ['ru-KZ', 'ru'],
    ['en-RU', 'ru'],
    ['be-BY', 'ru'],
    ['kk-KZ', 'ru'],
    ['en-US', 'en'],
    ['de-DE', 'en'],
    ['not_a_locale', 'en'],
    ['', 'en'],
  ] as const)('selects %s as %s', (locale, language) => {
    const { window } = createPrivacy({ locale });
    expect(window.__privacyI18n.getCurrentLanguage()).toBe(language);
  });

  it('gives a stored language priority over browser locale', () => {
    expect(
      createPrivacy({ locale: 'en-US', storedLanguage: 'ru' }).window
        .__privacyI18n.getCurrentLanguage()
    ).toBe('ru');
    expect(
      createPrivacy({ locale: 'ru-RU', storedLanguage: 'en' }).window
        .__privacyI18n.getCurrentLanguage()
    ).toBe('en');
  });

  it('renders the complete English policy and metadata', () => {
    const { document } = createPrivacy({ locale: 'en-US' });
    const text = document.body.textContent || '';

    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('Privacy Policy — Vezdepost');
    expect(
      document.querySelector('meta[name="description"]')?.getAttribute('content')
    ).toContain('how Vezdepost processes personal data');
    expect(document.querySelector('.back')?.textContent).toBe('Back to home');
    expect(document.querySelector('#data h2')?.textContent).toBe('Data we process');
    expect(document.querySelector('#purposes h2')?.textContent).toBe('How we use data');
    expect(document.querySelector('#sharing h2')?.textContent).toBe('Data sharing');
    expect(document.querySelector('#retention h2')?.textContent).toBe('Retention and security');
    expect(document.querySelector('#rights h2')?.textContent).toBe('Your rights');
    expect(document.querySelector('#cookies h2')?.textContent).toBe('Cookies and analytics');
    expect(document.querySelector('#changes h2')?.textContent).toBe('Policy changes');
    expect(document.querySelector('#contacts h2')?.textContent).toBe('Contact');
    expect(text).toContain('sole proprietor registered in Russia');
    expect(text).toContain('including Pinterest');
    expect(text).toContain('Request access, correction, restriction, or deletion');
    expect(document.querySelector('footer')?.textContent).toContain('Home');
  });

  it('renders complete Russian policy copy', () => {
    const { document } = createPrivacy({ locale: 'ru-RU' });
    const text = document.body.textContent || '';

    expect(document.documentElement.lang).toBe('ru');
    expect(document.title).toBe('Политика конфиденциальности — Vezdepost');
    expect(document.querySelector('#data h2')?.textContent).toBe('Какие данные мы обрабатываем');
    expect(document.querySelector('#contacts h2')?.textContent).toBe('Контакты');
    expect(text).toContain('13 августа 2026 года');
    expect(text).toContain('включая Pinterest');
  });

  it('switches immediately, persists the choice, and updates button state', () => {
    const { document, window } = createPrivacy({ locale: 'en-US' });

    document.querySelector<HTMLButtonElement>('[data-language="ru"]')!.click();

    expect(window.__privacyI18n.getCurrentLanguage()).toBe('ru');
    expect(document.documentElement.lang).toBe('ru');
    expect(document.querySelector('[data-language="ru"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-language="en"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(window.localStorage.getItem('vezdepost-language')).toBe('ru');
  });

  it('initializes, reveals, and switches when storage is unavailable', () => {
    const { document, window } = createPrivacy({
      locale: 'en-US',
      storageThrows: true,
    });

    expect(window.__privacyI18n.getCurrentLanguage()).toBe('en');
    expect(document.documentElement.classList).not.toContain('i18n-pending');
    document.querySelector<HTMLButtonElement>('[data-language="ru"]')!.click();
    expect(window.__privacyI18n.getCurrentLanguage()).toBe('ru');
  });

  it('preserves public identity, canonical URL, and contact in both languages', () => {
    const { document, window } = createPrivacy({ locale: 'en-US' });

    expect(
      document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    ).toBe('https://vezdepost.ru/privacy/');
    window.__privacyI18n.applyLanguage('ru');
    const operator = document.querySelector('[data-i18n-html="intro.operator"]');
    expect(operator?.textContent).toContain('Рокина Татьяна Сергеевна');
    expect(operator?.textContent).toContain(LEGAL_ADDRESS.ru);

    window.__privacyI18n.applyLanguage('en');
    expect(operator?.textContent).toContain('T. S. Rokina');
    expect(operator?.textContent).not.toContain('Рокина Татьяна Сергеевна');
    expect(operator?.textContent).toContain(LEGAL_ADDRESS.en);
    expect(operator?.textContent).toContain('433903178209');
    expect(operator?.textContent).toContain('326430000074285');
    const contacts = document.querySelector('[data-i18n-html="contacts.body"]');
    expect(contacts?.textContent).toContain(
      '@FedrBodr, acting on behalf of sole proprietor T. S. Rokina'
    );
    window.__privacyI18n.applyLanguage('ru');
    expect(contacts?.textContent).toContain(
      '@FedrBodr — отвечает от имени ИП Рокиной Т. С.'
    );
    expect(
      document.querySelector('a[href="https://t.me/FedrBodr"]')?.textContent
    ).toContain('@FedrBodr');
    expect(document.body.textContent).not.toContain('07.08.1987');
  });
});

declare global {
  interface Window {
    __landingI18n: {
      languageFromLocale: (locale?: string) => 'ru' | 'en';
      detectLanguage: () => 'ru' | 'en';
      getCurrentLanguage: () => 'ru' | 'en';
      applyLanguage: (language: 'ru' | 'en', persist?: boolean) => void;
      translations: Record<'ru' | 'en', Record<string, string>>;
    };
    __privacyI18n: {
      languageFromLocale: (locale?: string) => 'ru' | 'en';
      detectLanguage: () => 'ru' | 'en';
      getCurrentLanguage: () => 'ru' | 'en';
      applyLanguage: (language: 'ru' | 'en', persist?: boolean) => void;
      translations: Record<'ru' | 'en', Record<string, string>>;
    };
    __termsI18n: {
      languageFromLocale: (locale?: string) => 'ru' | 'en';
      detectLanguage: () => 'ru' | 'en';
      getCurrentLanguage: () => 'ru' | 'en';
      applyLanguage: (language: 'ru' | 'en', persist?: boolean) => void;
      translations: Record<'ru' | 'en', Record<string, string>>;
    };
    ym?: (...args: unknown[]) => void;
  }
}

describe('public seller requisites', () => {
  it('shows the same requisites footer on every public page', () => {
    for (const [page, html] of Object.entries(publicPages())) {
      expect(html, page).toContain(page.startsWith('blog/en/') ? LEGAL_FOOTER.en : LEGAL_FOOTER.ru);
    }
  });

  it('uses the English requisites in the landing, privacy and terms dictionaries', () => {
    const pages = publicPages();
    for (const page of ['index.html', 'privacy/index.html', 'terms/index.html']) {
      expect(pages[page], page).toContain(LEGAL_FOOTER.en);
    }
  });

  it('keeps no previous requisites or street address on public pages', () => {
    for (const [page, html] of Object.entries(publicPages())) {
      for (const previous of PREVIOUS_REQUISITES) {
        // The blog author byline is authorship, not seller requisites.
        // The MAX bot id contains digits of a previous INN, the link itself is current.
        const checked = html
          .replace(/Дмитрий Федоренко|Dmitry Fedorenko/g, '')
          .replaceAll(MAX_BOT_URL, '');
        expect(checked, `${page}: ${previous}`).not.toContain(previous);
      }
      const withoutOfferAddress =
        page === 'terms/index.html'
          ? html
              .replaceAll(CORRESPONDENCE_ADDRESS.ru, '')
              .replaceAll(CORRESPONDENCE_ADDRESS.en, '')
          : html;
      expect(withoutOfferAddress, page).not.toMatch(/ул\.|д\. \d|St\. \d/);
    }
  });
});

describe('terms of service and public offer', () => {
  it('has matching, non-empty Russian and English dictionaries', () => {
    const { window } = createTerms();
    const { ru, en } = window.__termsI18n.translations;

    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
    expect(Object.values(ru).every(Boolean)).toBe(true);
    expect(Object.values(en).every(Boolean)).toBe(true);
  });

  it('binds every terms translation key in both dictionaries', () => {
    const { document, window } = createTerms();
    const boundKeys = Array.from(
      document.querySelectorAll(
        '[data-i18n], [data-i18n-html], [data-i18n-content], [data-i18n-aria-label]'
      )
    ).flatMap((element) =>
      [
        element.getAttribute('data-i18n'),
        element.getAttribute('data-i18n-html'),
        element.getAttribute('data-i18n-content'),
        element.getAttribute('data-i18n-aria-label'),
      ].filter((key): key is string => Boolean(key))
    );

    expect(boundKeys.length).toBeGreaterThan(50);
    for (const key of boundKeys) {
      expect(window.__termsI18n.translations.ru[key], `ru.${key}`).toBeTruthy();
      expect(window.__termsI18n.translations.en[key], `en.${key}`).toBeTruthy();
    }
  });

  it('renders the acquiring offer sections in Russian', () => {
    const { document } = createTerms({ locale: 'ru-RU' });
    const section = (id: string) =>
      document.querySelector(`#${id}`)?.textContent || '';

    expect(document.title).toBe('Публичная оферта и условия использования — Vezdepost');
    expect(document.querySelector('#offer h2')?.textContent).toBe('Акцепт оферты и заключение договора');
    expect(document.querySelector('#payment h2')?.textContent).toBe('Порядок оплаты');
    expect(document.querySelector('#delivery h2')?.textContent).toBe('Порядок оказания услуги');
    expect(document.querySelector('#refund h2')?.textContent).toBe('Отказ от услуги и возврат денег');
    expect(document.querySelector('#security h2')?.textContent).toBe('Безопасность платежей');
    expect(document.querySelector('#disputes h2')?.textContent).toBe('Споры и применимое право');
    expect(document.querySelector('.lead')?.textContent).toContain('пункт 2 статьи 437');
    expect(section('offer')).toContain('пункт 3 статьи 438');
    expect(section('payment')).toContain('АО «Альфа-Банк»');
    expect(section('payment')).toContain('СБП');
    expect(section('payment')).toContain('кассовый чек');
    expect(section('delivery')).toContain('электронная услуга');
    expect(section('refund')).toContain('10 календарных дней');
    expect(section('refund')).toContain('Наличными деньги за оплату картой не возвращаются');
    expect(section('security')).toContain('PCI DSS');
    expect(section('responsibility')).toContain('за пределами России');
  });

  it('renders the acquiring offer sections in English', () => {
    const { document } = createTerms({ locale: 'en-US' });

    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('Public Offer and Terms of Service — Vezdepost');
    expect(document.querySelector('#payment h2')?.textContent).toBe('How to pay');
    expect(document.querySelector('#delivery h2')?.textContent).toBe('How the service is provided');
    expect(document.querySelector('#refund h2')?.textContent).toBe('Cancellation and refunds');
    expect(document.querySelector('#security h2')?.textContent).toBe('Payment security');
    expect(document.querySelector('#refund')?.textContent).toContain('within 10 calendar days');
    expect(document.querySelector('#price a')?.getAttribute('href')).toBe('/#pricing');
  });

  it('names the seller once in the English contacts', () => {
    const { document } = createTerms({ locale: 'en-US' });
    const contacts = document.querySelector('[data-i18n-html="contacts.body"]')?.textContent || '';

    expect(contacts.match(/T\. S\. Rokina/g)).toHaveLength(1);
    expect(contacts).toContain('@FedrBodr, acting on behalf of sole proprietor T. S. Rokina');
    expect(contacts).toContain('433903178209');
  });

  it.each(['ru', 'en'] as const)('lists every claim contact in the %s refund, disputes and contacts', (language) => {
    const { document } = createTerms({ locale: language === 'ru' ? 'ru-RU' : 'en-US' });

    for (const key of ['refund.how', 'disputes.body', 'contacts.body']) {
      const links = Array.from(
        document.querySelectorAll(`[data-i18n-html="${key}"] a`)
      ).map((link) => link.getAttribute('href'));
      expect(links, key).toEqual(expect.arrayContaining(CLAIM_CONTACTS));
    }
  });

  it.each(['ru', 'en'] as const)('shows the correspondence address in the %s operator and contacts', (language) => {
    const { document } = createTerms({ locale: language === 'ru' ? 'ru-RU' : 'en-US' });

    for (const key of ['intro.operator', 'contacts.body']) {
      expect(document.querySelector(`[data-i18n-html="${key}"]`)?.textContent, key).toContain(
        CORRESPONDENCE_ADDRESS[language]
      );
    }
  });

  // Fails on purpose until the owner sends the address: do not merge before that.
  it('has no correspondence address placeholder left', () => {
    const placeholders = termsHtml.split('\n').flatMap((line, index) =>
      /\[(адрес для корреспонденции|correspondence address)\]/.test(line)
        ? [`deploy/landing/terms/index.html:${index + 1}`]
        : []
    );
    expect(placeholders).toEqual([]);
  });

  it('is linked from the footer of every other public page and from the sitemap', () => {
    for (const [page, html] of Object.entries(publicPages())) {
      if (page === 'terms/index.html') continue;
      expect(html, page).toContain('href="/terms/"');
    }
    const { window } = createPrivacy({ locale: 'en-US' });
    expect(window.document.querySelector('footer a[href="/terms/"]')?.textContent).toBe(
      'Public Offer and Terms of Service'
    );
    expect(
      readFileSync(join(process.cwd(), 'deploy/landing/sitemap.xml'), 'utf8')
    ).toContain('<loc>https://vezdepost.ru/terms/</loc>');
  });
});

// The proposed tariffs, pending the owner's approval. This table is the
// reference: change a value here and the tests list every place on the landing,
// in the offer and in llms.txt that still shows the old one.
const TARIFFS = {
  free: { month: 0, year: 0, channels: 3, posts: 50 },
  plus: { month: 290, year: 2900, channels: 10 },
  team: { month: 790, year: 7900, channels: 30 },
};
const NOTICE_DAYS = 30;
const EARLY_USER_MONTHS = 12;

describe('tariffs on the landing and in the offer', () => {
  const languages = ['ru', 'en'] as const;
  type Language = (typeof languages)[number];

  const normalize = (text?: string | null) =>
    (text || '').replace(/\s+/g, ' ').trim();
  const money = (language: Language, value: number) =>
    language === 'ru'
      ? `${String(value).replace(/\B(?=(\d{3})+$)/g, ' ')} ₽`
      : `₽${value.toLocaleString('en-US')}`;
  const amounts = (text: string) =>
    (text.match(/₽\d[\d,]*|\d[\d ]*₽/g) || []).map((match) =>
      Number(match.replace(/\D/g, ''))
    );
  const channels = (language: Language, value: number) =>
    language === 'ru'
      ? new RegExp(`до ${value} (подключённых )?каналов`, 'i')
      : new RegExp(`up to ${value} (connected )?channels`, 'i');
  const postsPerMonth = (language: Language) =>
    language === 'ru'
      ? new RegExp(`до ${TARIFFS.free.posts} публикаций в месяц`, 'i')
      : new RegExp(`up to ${TARIFFS.free.posts} publications (a|per) month`, 'i');

  const landing = (language: Language) => {
    const page = createLanding();
    page.window.__landingI18n.applyLanguage(language);
    return page;
  };
  const card = (language: Language, plan: keyof typeof TARIFFS) =>
    normalize(
      landing(language).document.querySelector(
        `#pricing .price-card[data-plan="${plan}"]`
      )?.textContent
    );
  const offer = (language: Language) => {
    const page = createTerms();
    page.window.__termsI18n.applyLanguage(language);
    return page;
  };
  const offerPrice = (language: Language) =>
    normalize(offer(language).document.querySelector('#price')?.textContent);

  it('charges ten months for a year', () => {
    for (const { month, year } of Object.values(TARIFFS)) {
      expect(year).toBe(month * 10);
    }
  });

  it.each(languages)('shows every price and limit on the %s cards', (language) => {
    expect(amounts(card(language, 'free'))).toEqual([0]);
    expect(card(language, 'free')).toMatch(channels(language, TARIFFS.free.channels));
    expect(card(language, 'free')).toMatch(postsPerMonth(language));
    for (const plan of ['plus', 'team'] as const) {
      const { month, year } = TARIFFS[plan];
      expect(amounts(card(language, plan)), plan).toEqual([month, year]);
      expect(card(language, plan), plan).toMatch(
        channels(language, TARIFFS[plan].channels)
      );
    }
  });

  it.each(languages)('repeats the same prices and limits in the %s offer', (language) => {
    const text = offerPrice(language);
    const { free, plus, team } = TARIFFS;
    expect(amounts(text)).toEqual([plus.month, plus.year, team.month, team.year]);
    for (const { channels: limit } of [free, plus, team]) {
      expect(text).toMatch(channels(language, limit));
    }
    expect(text).toMatch(postsPerMonth(language));
  });

  it('repeats the same prices and limits in llms.txt', () => {
    const text = normalize(
      readFileSync(join(process.cwd(), 'deploy/landing/llms.txt'), 'utf8')
    );
    for (const plan of ['plus', 'team'] as const) {
      expect(text).toContain(money('ru', TARIFFS[plan].month));
      expect(text).toContain(money('ru', TARIFFS[plan].year));
      expect(text).toMatch(channels('ru', TARIFFS[plan].channels));
    }
    expect(text).toMatch(channels('ru', TARIFFS.free.channels));
    expect(text).toMatch(postsPerMonth('ru'));
  });

  it.each(languages)('sells the same plan contents on the %s cards and in the offer', (language) => {
    const contents = {
      unlimited: { ru: /публикации без (лимита|ограничения)/i, en: /unlimited publications/i },
      api: { ru: /публичный API и вебхуки/i, en: /public API and webhooks/i },
      everythingInPlus: { ru: /всё, что в тарифе «Плюс»/i, en: /everything in Plus/i },
      members: { ru: /участники команды/i, en: /team members/i },
      support: { ru: /приоритетная поддержка/i, en: /priority support/i },
    };
    const plans = {
      free: [],
      plus: ['unlimited', 'api'],
      team: ['everythingInPlus', 'members', 'support'],
    } as const;
    const { translations } = offer(language).window.__termsI18n;
    const [plus, team] = translations[language]['price.paid'].split(';');
    const offered = { free: translations[language]['price.free'], plus, team };
    for (const plan of ['free', 'plus', 'team'] as const) {
      const sold = (text: string) =>
        Object.entries(contents)
          .filter(([, pattern]) => pattern[language].test(text))
          .map(([name]) => name);
      expect(sold(card(language, plan)), `${plan} card`).toEqual(plans[plan]);
      expect(sold(offered[plan]), `${plan} offer`).toEqual(plans[plan]);
    }
  });

  // PermissionsService.check counts from the monthly anniversary of the sign-up.
  it.each(languages)('says in %s when the month of the limit starts', (language) => {
    const month =
      language === 'ru'
        ? /месяц отсчитывается от даты регистрации, а не с первого числа/i
        : /month runs from your sign-up date, not from the first day of the calendar month/i;
    expect(normalize(landing(language).document.querySelector('#pricing')?.textContent)).toMatch(month);
    expect(offerPrice(language)).toMatch(month);
  });

  it('shows the self-hosted price the same way in both languages', () => {
    for (const language of languages) {
      const price = landing(language).document.querySelector(
        '#pricing [data-i18n="pricing.selfHost.price"]'
      );
      expect(normalize(price?.textContent)).toBe(money(language, 0));
    }
  });

  it('describes the cloud in llms.txt as free for now and repeats the notice period', () => {
    const llms = readFileSync(join(process.cwd(), 'deploy/landing/llms.txt'), 'utf8');
    expect(llms.split('\n').find((line) => line.startsWith('>'))).toMatch(/сейчас бесплатн/);
    expect(llms).not.toMatch(/a free cloud/i);
    expect(llms).toContain(`за ${NOTICE_DAYS} дней`);
  });

  it('keeps the blog comparison in line with the announced plans', () => {
    const blog = (file: string) =>
      new JSDOM(
        readFileSync(join(process.cwd(), 'deploy/landing/blog', file, 'index.html'), 'utf8')
      ).window.document;
    for (const [file, off, plan] of [
      ['servisy-avtopostinga', /оплата ещё не включена/i, /после запуска оплаты.*тариф.*«Команда»/],
      ['en/auto-posting-services', /payments are not enabled yet/i, /after payments launch.*Team plan/],
    ] as const) {
      const document = blog(file);
      const text = normalize(document.querySelector('article, main')?.textContent);
      expect(text, file).not.toMatch(/Если когда-нибудь появится подписка|If a subscription ever/i);
      expect(text, file).toMatch(off);
      expect(document.querySelector('a[href="/#pricing"]'), file).not.toBeNull();
      const row = [...document.querySelectorAll('tr')].find((tr) =>
        /^(Команда|Team)$/.test(normalize(tr.cells[0]?.textContent))
      );
      expect(normalize(row?.cells[1]?.textContent), file).toMatch(plan);
    }
  });

  it.each(languages)('repeats the free limits in the %s FAQ', (language) => {
    const answer =
      landing(language).window.__landingI18n.translations[language][
        'faq.free.answer'
      ];
    expect(answer).toMatch(channels(language, TARIFFS.free.channels));
    expect(answer).toMatch(postsPerMonth(language));
  });

  // countPostsFromDay counts Post rows: one per channel and per thread part.
  it.each(languages)('explains in %s that every channel is a separate publication', (language) => {
    const rule =
      language === 'ru'
        ? /в три канала.*три публикации.*(комментарий|часть цепочки).*отдельн/i
        : /three channels.*three publications.*(comment|thread).*separate/i;
    expect(normalize(landing(language).document.querySelector('#pricing')?.textContent)).toMatch(rule);
    expect(offerPrice(language)).toMatch(rule);
  });

  it.each(languages)('says in %s that payments are off and the launch is announced in advance', (language) => {
    const off =
      language === 'ru' ? /оплата( в сервисе)? (ещё )?не включена/i : /payments are not (enabled|open) yet/i;
    const notice =
      language === 'ru'
        ? new RegExp(`за ${NOTICE_DAYS} дней`)
        : new RegExp(`${NOTICE_DAYS} days`);
    const free = language === 'ru' ? /сейчас.*бесплатн/i : /free/i;
    const { document, window } = landing(language);
    const texts = {
      subtitle: normalize(document.querySelector('#pricing .sub')?.textContent),
      faq: window.__landingI18n.translations[language]['faq.free.answer'],
      offer: offerPrice(language),
    };
    for (const [place, text] of Object.entries(texts)) {
      expect(text, place).toMatch(off);
      expect(text, place).toMatch(notice);
      expect(text, place).toMatch(free);
    }
    for (const plan of ['plus', 'team'] as const) {
      expect(card(language, plan), plan).toMatch(off);
    }
    expect(normalize(document.querySelector('.badge')?.textContent)).toMatch(
      language === 'ru' ? /сейчас бесплатно/ : /free for now/
    );
  });

  it.each(languages)('keeps the early users promise the same in %s', (language) => {
    const promise =
      language === 'ru'
        ? new RegExp(`${EARLY_USER_MONTHS} месяцев`)
        : new RegExp(`${EARLY_USER_MONTHS} months`);
    expect(card(language, 'free')).toMatch(promise);
    expect(offerPrice(language)).toMatch(promise);
    expect(
      landing(language).window.__landingI18n.translations[language]['faq.free.answer']
    ).toMatch(promise);
  });

  it.each(languages)('drops the old %s promise of a price split among users', (language) => {
    const text = Object.values(
      landing(language).window.__landingI18n.translations[language]
    ).join(' ');
    expect(text).not.toMatch(/поровну|тем ниже цена|split equally|share will fall/i);
    expect(text).not.toMatch(/если .{0,30}понадобится подписка|if a subscription/i);
  });

  it.each(languages)('promises notice and a protected paid period on %s price changes', (language) => {
    const changes = normalize(offer(language).document.querySelector('#changes')?.textContent);
    expect(changes).toMatch(
      language === 'ru'
        ? new RegExp(`Об изменении цен.*за ${NOTICE_DAYS} дней.*не применяется к уже оплаченному периоду`)
        : new RegExp(`price changes.*${NOTICE_DAYS} days.*does not apply to a period already paid for`, 'i')
    );
  });

  it.each(languages)('leaves no placeholders or unconfirmed tax claims in %s', (language) => {
    for (const { document } of [landing(language), offer(language)]) {
      document.querySelectorAll('script, style').forEach((node) => node.remove());
      const text = normalize(document.body.textContent);
      expect(text).not.toMatch(/\[[^\]]*\]|\b(TODO|TBD|XXX)\b|\?\?\?|уточнить|подставить/);
      expect(text).not.toMatch(/НДС|\bVAT\b/);
    }
  });

  it.each(languages)('does not sell the AI assistant in %s while the cloud has no AI key', (language) => {
    const compose = readFileSync(join(process.cwd(), 'docker-compose.yaml'), 'utf8');
    expect(compose).toContain("OPENAI_API_KEY: ''");
    const text = `${normalize(landing(language).document.querySelector('#pricing')?.textContent)} ${offerPrice(language)}`;
    expect(text).not.toMatch(/\bAI\b|ИИ(?![а-яё])/);
  });

  it('serves the Russian copy in the markup for readers without JavaScript', () => {
    for (const [html, { ru }] of [
      [landingHtml, landing('ru').window.__landingI18n.translations],
      [termsHtml, offer('ru').window.__termsI18n.translations],
    ] as const) {
      const { document } = new JSDOM(html).window;
      const plain = document.createElement('div');
      for (const node of document.querySelectorAll('[data-i18n], [data-i18n-html]')) {
        const key = node.getAttribute('data-i18n') || node.getAttribute('data-i18n-html')!;
        plain.innerHTML = ru[key];
        expect(normalize(node.textContent), key).toBe(normalize(plain.textContent));
      }
    }
  });
});

describe('landing first-touch cookie', () => {
  const run = (cookie: string, url: string, referrer: string) => {
    const dom = new JSDOM(landingHtml, {
      runScripts: 'outside-only',
      url,
      referrer,
    });
    const { window } = dom;
    if (cookie) {
      window.document.cookie = cookie;
    }
    const script = [...window.document.querySelectorAll('script')].find((s) =>
      s.textContent?.includes('vp_first_touch')
    );
    window.eval(script!.textContent!);
    const raw = window.document.cookie
      .split('; ')
      .find((c) => c.startsWith('vp_first_touch='))!;
    return JSON.parse(decodeURIComponent(raw.split('=').slice(1).join('=')));
  };

  it('stores the referrer and utm tags of the first visit', async () => {
    const { parseFirstTouch } = await import(
      '../../libraries/helpers/src/utils/first.touch'
    );
    const touch = run(
      '',
      'https://vezdepost.ru/?utm_source=vk&utm_campaign=belovo&x=1',
      'https://www.google.com/'
    );

    expect(touch).toMatchObject({
      src: 'landing',
      ref: 'https://www.google.com/',
      path: '/?utm_source=vk&utm_campaign=belovo&x=1',
      utm: { utm_source: 'vk', utm_campaign: 'belovo' },
    });
    expect(parseFirstTouch(JSON.stringify(touch))).toEqual(touch);
  });

  it('keeps an existing first touch', () => {
    const existing = encodeURIComponent(JSON.stringify({ src: 'app', ref: 'first' }));
    const touch = run(
      `vp_first_touch=${existing}`,
      'https://vezdepost.ru/?utm_source=later',
      'https://later.example/'
    );

    expect(touch).toEqual({ src: 'app', ref: 'first' });
  });
});
