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
// Installation on the client's server: prices and support.
const INSTALL_PATH = '/na-vashih-serverah/';
const installFile = join(process.cwd(), 'deploy/landing/na-vashih-serverah/index.html');
const installHtml = existsSync(installFile) ? readFileSync(installFile, 'utf8') : '';
// The only prices of the installation service, approved by the owner on 2026-12-30.
const INSTALL_PRICES = {
  ru: ['от 90 000 ₽', 'от 10 000 ₽ в месяц', '100 000 ₽ в месяц'],
  en: ['from 90,000 ₽', 'from 10,000 ₽ per month', '100,000 ₽ per month'],
};
// The day competitor prices were last read from their official sites.
const COMPETITORS_CHECKED = { iso: '2026-12-30', ru: '30 декабря 2026 года', en: 'December 30, 2026' };

// Public seller requisites. The address is the city only: the seller's home
// address is never published.
const LEGAL_ADDRESS = {
  ru: 'г. Москва',
  en: 'Moscow',
};
const SELLER_INN = '772373964340';
const SELLER_OGRNIP = '326774600702237';
const LEGAL_FOOTER = {
  ru: `ИП Федоренко Дмитрий Александрович · ИНН ${SELLER_INN} · ОГРНИП ${SELLER_OGRNIP}<br>${LEGAL_ADDRESS.ru} · <a href="tel:+79265803341">+7 (926) 580-33-41</a> · <a href="https://t.me/FedrBodr">Telegram @FedrBodr</a>`,
  en: `Sole proprietor D. A. Fedorenko · INN ${SELLER_INN} · OGRNIP ${SELLER_OGRNIP}<br>${LEGAL_ADDRESS.en} · <a href="tel:+79265803341">+7 (926) 580-33-41</a> · <a href="https://t.me/FedrBodr">Telegram @FedrBodr</a>`,
};
// Where buyers send claims and questions.
const CLAIM_CONTACTS = [
  'https://t.me/FedrBodr',
  'tel:+79265803341',
  'https://max.ru/id772373964340_bot',
  'mailto:fedrbodr@gmail.com',
];
// The day the new seller and the offer go live.
const EFFECTIVE = { iso: '2027-01-01', ru: '1 января 2027 года', en: 'January 1, 2027' };
// The privacy policy has its own date: it changed with the analytics.
const PRIVACY_EFFECTIVE = { ru: '1 января 2027 года', en: 'January 1, 2027' };

const publicPages = (): Record<string, string> => {
  const pages: Record<string, string> = {
    'index.html': landingHtml,
    'privacy/index.html': privacyHtml,
    'terms/index.html': termsHtml,
    'na-vashih-serverah/index.html': installHtml,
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

const createInstall = (options: LandingOptions = {}) => {
  const page = createLegalPage(
    installHtml,
    `https://vezdepost.ru${INSTALL_PATH}`,
    'install-i18n',
    options
  );
  if (options.ym) page.window.ym = options.ym as never;
  const goals = page.document.querySelector('script#install-goals');
  expect(goals).not.toBeNull();
  page.window.eval(goals!.textContent || '');
  return page;
};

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
    expect(text).toContain(PRIVACY_EFFECTIVE.ru);
    expect(text).toContain('включая Pinterest');
  });

  it.each([
    ['ru-RU', 'не отзывает доступ', 'в течение семи дней', 'Вебвизор', 'До выбора канала'],
    ['en-US', 'does not revoke', 'within seven days', 'Session Replay', 'Until you choose a channel'],
  ] as const)(
    'explains the use of YouTube API Services in %s',
    (locale, revocation, deletion, replay, beforeChoice) => {
      const { document } = createPrivacy({ locale });
      const section = document.querySelector('#youtube');

      expect(section?.textContent).toContain('YouTube API Services');
      expect(section?.textContent).toContain(revocation);
      expect(section?.textContent).toContain(deletion);
      // it records the pages, so it sees the channel and its statistics
      expect(section?.textContent).toContain(replay);
      expect(section?.textContent).toContain(beforeChoice);
      // the links the YouTube API policies ask for
      expect(
        Array.from(section?.querySelectorAll('a') || []).map((link) =>
          link.getAttribute('href')
        )
      ).toEqual([
        'https://www.youtube.com/t/terms',
        'https://policies.google.com/privacy',
        'https://security.google.com/settings/security/permissions',
        '#contacts',
      ]);
    }
  );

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
    expect(operator?.textContent).toContain('Федоренко Дмитрий Александрович');
    expect(operator?.textContent).toContain(LEGAL_ADDRESS.ru);

    window.__privacyI18n.applyLanguage('en');
    expect(document.querySelector('.updated')?.textContent).toContain(PRIVACY_EFFECTIVE.en);
    expect(operator?.textContent).toContain('D. A. Fedorenko');
    expect(operator?.textContent).not.toContain('Федоренко');
    expect(operator?.textContent).toContain(LEGAL_ADDRESS.en);
    expect(operator?.textContent).toContain(SELLER_INN);
    expect(operator?.textContent).toContain(SELLER_OGRNIP);
    // The operator answers personally, nobody acts on their behalf.
    const contacts = document.querySelector('[data-i18n-html="contacts.body"]');
    expect(contacts?.textContent).not.toContain('on behalf of');
    window.__privacyI18n.applyLanguage('ru');
    expect(contacts?.textContent).not.toContain('от имени');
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
    __installI18n: {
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
    for (const page of ['index.html', 'privacy/index.html', 'terms/index.html', 'na-vashih-serverah/index.html']) {
      expect(pages[page], page).toContain(LEGAL_FOOTER.en);
    }
  });

  // An allowlist instead of a list of former details: the repository keeps no
  // personal data of a former seller, and any other mismatch fails too.
  it('shows no other seller, phone, Telegram account or address', () => {
    const all = (html: string, pattern: RegExp) => [
      ...new Set([...html.matchAll(pattern)].map((match) => match[1])),
    ];
    for (const [page, html] of Object.entries(publicPages())) {
      expect(all(html, /(?:ИНН|INN) (\d+)/g), page).toEqual([SELLER_INN]);
      expect(all(html, /(?:ОГРНИП|OGRNIP) (\d+)/g), page).toEqual([SELLER_OGRNIP]);
      expect(all(html, /tel:([+\d]+)/g), page).toEqual(['+79265803341']);
      expect(all(html, /(\+7[\s(][\d\s()-]+\d)/g), page).toEqual(['+7 (926) 580-33-41']);
      expect(all(html, /t\.me\/(\w+)/g), page).toEqual(['FedrBodr']);
      for (const name of all(html, /(?:ИП|ндивидуальный предприниматель|ole proprietor) ([А-ЯA-Z][а-яa-z.]+ ?[А-ЯA-Z][а-яa-z.]+ [А-ЯA-Z][а-яa-z]+)/g)) {
        expect(['Федоренко Дмитрий Александрович', 'D. A. Fedorenko'], page).toContain(name);
      }
      expect(html, page).not.toMatch(/ул\.|д\. \d|St\. \d|[а-я]ская область|[a-z] Region\b/);
    }
  });

  it('keeps the replaced phone number out of every place with requisites', () => {
    // Joined here so that a search for the number finds nothing in the repository.
    const replacedPhone = ['996', '362', '05', '14'].join('');
    const files = [
      'deploy/landing/llms.txt',
      'deploy/blog/build.mjs',
      'docker-compose.override.yaml',
      'docs/PROJECT.md',
    ].map((file) => [file, readFileSync(join(process.cwd(), file), 'utf8')]);
    for (const [name, text] of [...Object.entries(publicPages()), ...files]) {
      expect(text.replace(/[\s()+-]/g, ''), name).not.toContain(replacedPhone);
    }
  });

  it('names the seller and links the offer in llms.txt', () => {
    const llms = readFileSync(join(process.cwd(), 'deploy/landing/llms.txt'), 'utf8');
    expect(llms).toContain(
      `ИП Федоренко Дмитрий Александрович, ИНН ${SELLER_INN}, ОГРНИП ${SELLER_OGRNIP}, ${LEGAL_ADDRESS.ru}`
    );
    expect(llms).toContain('+7 (926) 580-33-41');
    expect(llms).toContain('(https://vezdepost.ru/terms/)');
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
    expect(section('payment')).toContain('АО «ТБанк»');
    expect(section('payment')).toContain('СБП');
    expect(section('payment')).toContain('кассовый чек');
    expect(section('delivery')).toContain('электронная услуга');
    expect(section('refund')).toContain('10 календарных дней');
    expect(section('refund')).toContain('Наличными деньги за оплату картой не возвращаются');
    expect(section('security')).toContain('PCI DSS');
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
    expect(document.querySelector('#payment')?.textContent).toContain('TBank JSC');
  });

  it.each(['ru', 'en'] as const)('names the seller in the %s operator and contacts', (language) => {
    const { document } = createTerms({ locale: language === 'ru' ? 'ru-RU' : 'en-US' });
    const name = language === 'ru' ? 'Федоренко Дмитрий Александрович' : 'D. A. Fedorenko';

    for (const key of ['intro.operator', 'contacts.body']) {
      const text = document.querySelector(`[data-i18n-html="${key}"]`)?.textContent || '';
      expect(text.split(name), key).toHaveLength(2);
      expect(text, key).toContain(SELLER_INN);
      expect(text, key).toContain(SELLER_OGRNIP);
      expect(text, key).toContain(LEGAL_ADDRESS[language]);
      expect(text, key).not.toMatch(/от имени|on behalf of/);
    }
    expect(document.querySelector('.updated')?.textContent).toContain(EFFECTIVE[language]);
  });

  it.each([
    ['ru', 'вы соглашаетесь с Условиями использования YouTube'],
    ['en', 'you agree to the YouTube Terms of Service'],
  ] as const)('binds people who connect YouTube to its terms in %s', (language, consent) => {
    const { document } = createTerms({ locale: language === 'ru' ? 'ru-RU' : 'en-US' });
    const accounts = document.querySelector('#accounts');

    expect(accounts?.textContent).toContain(consent);
    expect(
      accounts?.querySelector('a[href="https://www.youtube.com/t/terms"]')
    ).not.toBeNull();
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

  it.each(['ru', 'en'] as const)('names no other bank and makes no tax claims in %s', (language) => {
    const { document } = createTerms({ locale: language === 'ru' ? 'ru-RU' : 'en-US' });
    document.querySelectorAll('script, style').forEach((node) => node.remove());
    const text = document.body.textContent || '';

    expect(text).not.toMatch(/НДС|\bVAT\b|налогооблож|самозанят|\btax/i);
    expect(text).not.toMatch(/\[[^\]]*\]|\b(TODO|TBD|XXX)\b|\?\?\?/);
    expect(text).not.toMatch(/Альфа|Alfa/);
  });

  it('serves the Russian copy in the markup for readers without JavaScript', () => {
    for (const [html, { ru }] of [
      [privacyHtml, createPrivacy().window.__privacyI18n.translations],
      [termsHtml, createTerms().window.__termsI18n.translations],
    ] as const) {
      const { document } = new JSDOM(html).window;
      const plain = document.createElement('div');
      for (const node of document.querySelectorAll('[data-i18n], [data-i18n-html]')) {
        const key = node.getAttribute('data-i18n') || node.getAttribute('data-i18n-html')!;
        plain.innerHTML = ru[key];
        expect(node.innerHTML, key).toBe(plain.innerHTML);
      }
    }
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
    ).toContain(
      `<loc>https://vezdepost.ru/terms/</loc>\n    <lastmod>${EFFECTIVE.iso}</lastmod>`
    );
  });
});

// The tariffs approved by the owner on 2026-12-31. This table is the
// reference: change a value here and the tests list every place on the landing,
// in the offer and in llms.txt that still shows the old one.
const TARIFFS = {
  free: { month: 0, year: 0, channels: 3, posts: 50 },
  plus: { month: 300, year: 3000, channels: 10 },
  team: { month: 1190, year: 11900, channels: 30 },
};
const NOTICE_DAYS = 30;
// Early users: one month of full access, decided on 2027-01-01. Still open: the
// day the month starts and the channel cap.
const EARLY_USER_CHANNELS = 30;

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

  const faq = (language: Language) =>
    landing(language).window.__landingI18n.translations[language]['faq.free.answer'];
  const pricing = (language: Language) =>
    normalize(landing(language).document.querySelector('#pricing')?.textContent);
  const llmsPrice = () =>
    normalize(
      readFileSync(join(process.cwd(), 'deploy/landing/llms.txt'), 'utf8')
        .split('\n')
        .find((line) => line.startsWith('- Цена:'))
    );

  // The paid plans stand in one sentence, Plus before Team, split by a semicolon.
  const expectPaidPlans = (language: Language, text: string) => {
    const parts = text.split(';');
    for (const plan of ['plus', 'team'] as const) {
      const name = { plus: /«Плюс» —|Plus is/, team: /«Команда» —|Team is/ }[plan];
      const own = parts.filter((part) => name.test(part));
      expect(own, plan).toHaveLength(1);
      const { month, year, channels: limit } = TARIFFS[plan];
      expect(amounts(own[0]), plan).toEqual([month, year]);
      const limits = [...own[0].matchAll(/(?:до|up to) (\d+) (?:каналов|channels)/gi)];
      expect(limits.map((match) => Number(match[1])), plan).toEqual([limit]);
    }
  };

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
      expect(card(language, plan), plan).toMatch(
        channels(language, TARIFFS[plan].channels)
      );
    }
  });

  // Decided on 2027-01-02: the year goes first. The sums come from the offer text.
  it.each(languages)('puts the yearly price of the %s offer before the monthly one', (language) => {
    const { document } = landing(language);
    const [plusMonth, plusYear, teamMonth, teamYear] = amounts(offerPrice(language));
    const plans = {
      plus: { month: plusMonth, year: plusYear, large: [plusYear / 12, plusYear] },
      team: { month: teamMonth, year: teamYear, large: [teamYear, Math.round(teamYear / 12)] },
    };
    for (const plan of ['plus', 'team'] as const) {
      const { month, year, large } = plans[plan];
      const tags = document.querySelectorAll(
        `#pricing [data-plan="${plan}"] .price-tag`
      );
      expect(
        amounts([...tags].map((tag) => normalize(tag.textContent)).join(' | ')),
        plan
      ).toEqual(large);
      expect(amounts(card(language, plan)), plan).toEqual([
        ...large,
        month * 12 - year,
        month,
      ]);
    }
  });

  it.each(languages)('promises on the %s cards only the refund the offer gives', (language) => {
    const promise = {
      ru: 'Откажетесь раньше — вернём деньги за неиспользованные дни. Условия возврата',
      en: 'Cancel early and we will refund the unused days. Refund terms',
    }[language];
    const { document } = landing(language);
    for (const plan of ['plus', 'team'] as const) {
      const refund = document.querySelector(
        `#pricing [data-plan="${plan}"] .price-refund`
      );
      expect(normalize(refund?.textContent), plan).toBe(promise);
      expect(refund?.querySelector('a')?.getAttribute('href'), plan).toBe(
        '/terms/#refund'
      );
    }
    expect(
      normalize(offer(language).document.querySelector('#refund')?.textContent)
    ).toMatch(
      language === 'ru'
        ? /за неиспользованную часть оплаченного периода, рассчитанную пропорционально оставшимся дням/
        : /the unused part of the paid period, calculated pro rata to the remaining days/
    );
  });

  it.each(languages)('repeats the same prices and limits in the %s offer', (language) => {
    const text = offerPrice(language);
    const { free, plus, team } = TARIFFS;
    expect(amounts(text)).toEqual([plus.month, plus.year, team.month, team.year]);
    expect(text).toMatch(channels(language, free.channels));
    expectPaidPlans(
      language,
      offer(language).window.__termsI18n.translations[language]['price.paid']
    );
    expect(text).toMatch(postsPerMonth(language));
  });

  it('repeats the same prices and limits in llms.txt', () => {
    const text = llmsPrice();
    const { plus, team } = TARIFFS;
    expect(amounts(text)).toEqual([plus.month, plus.year, team.month, team.year]);
    expectPaidPlans('ru', text);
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

  // Approved on 2027-01-01. countPostsFromDay still counts thread parts: WOK-1143.
  it.each(languages)('defines a publication the same way everywhere in %s', (language) => {
    const definition = {
      ru: 'Публикация — это выход поста в одном канале: один пост в три канала — это три публикации. Комментарии к посту и следующие части цепочки отдельно не считаются. Месяц отсчитывается от даты регистрации, а не с первого числа.',
      en: 'A publication is a post going out in one channel: one post sent to three channels is three publications. Comments on a post and the next parts of a thread are not counted separately. The month runs from your sign-up date, not from the first day of the calendar month.',
    }[language];
    const limit =
      language === 'ru'
        ? /до 50 публикаций в месяц\. $/
        : /up to 50 publications (a|per) month\. $/;
    const texts: Record<string, string> = {
      pricing: pricing(language),
      faq: faq(language),
      offer: offerPrice(language),
    };
    if (language === 'ru') texts.llms = llmsPrice();
    for (const [place, text] of Object.entries(texts)) {
      expect(text, place).toContain(definition);
      expect(text, place).not.toMatch(/считается отдельн|is a separate publication/i);
    }
    for (const place of ['faq', 'offer']) {
      expect(texts[place].split(definition)[0], place).toMatch(limit);
    }
  });

  it.each([
    ['ru', 'Честно: сейчас серверы оплачены из кармана автора. Платные тарифы покроют расходы на серверы и оплатят время человека, который делает и поддерживает сервис. Инвесторов у проекта нет, код открыт.'],
    ['en', 'Honestly: right now the author pays for the servers out of pocket. Paid plans will cover the server costs and pay for the time of the person who builds and maintains the service. The project has no investors, and the code is open.'],
  ] as const)('says in %s what the paid plans pay for', (language, text) => {
    expect(
      normalize(landing(language).document.querySelector('.honest')?.textContent)
    ).toBe(text);
    expect(faq(language)).toContain(text.split('. ')[1]);
  });

  it('promises nowhere a price without markup or for the servers only', () => {
    const pages = {
      ...publicPages(),
      'llms.txt': readFileSync(join(process.cwd(), 'deploy/landing/llms.txt'), 'utf8'),
    };
    for (const [page, text] of Object.entries(pages)) {
      expect(text, page).not.toMatch(
        /наценк|(no|or|without) markup|не бизнес|not a business|только (серверы|стоимость серверов)|server costs only|автору (сейчас )?ничего не нужно|nothing is needed now|одна такая зарплата|one such role/i
      );
    }
  });

  it.each(languages)('keeps the early users promise the same in %s', (language) => {
    const { channels: limit, posts } = TARIFFS.free;
    const promise = {
      ru: new RegExp(
        `до запуска оплаты, один месяц с даты запуска оплаты пользу[ею]тся сервисом без лимитов, с API, вебхуками и работой командой, если в аккаунте не больше ${EARLY_USER_CHANNELS} каналов\\. ` +
          `Дальше действует бесплатный тариф, как у всех: ${limit} канала и ${posts} публикаций в месяц\\.`
      ),
      en: new RegExp(
        `before the payment launch uses? the service without limits, with the API, webhooks, and teamwork, for one month from the payment launch date if the account has no more than ${EARLY_USER_CHANNELS} channels\\. ` +
          `After that, the free plan applies, as for everyone: ${limit} channels and ${posts} publications a month\\.`
      ),
    }[language];
    const texts: Record<string, string> = {
      card: card(language, 'free'),
      offer: offerPrice(language),
      faq: faq(language),
    };
    if (language === 'ru') texts.llms = llmsPrice();
    for (const [place, text] of Object.entries(texts)) {
      expect(text, place).toMatch(promise);
      expect(text, place).not.toMatch(/\d+ (месяц|months)|шесть месяцев|six months/i);
    }
  });

  // Who picks the channels that stay active is not decided: the texts must not say.
  it.each(languages)('says in %s what happens to channels above the free limit', (language) => {
    const { channels: limit } = TARIFFS.free;
    const rule = {
      ru: `Каналы сверх ${limit} не удаляются, но публиковать на бесплатном тарифе можно только в ${limit} канала, остальные ждут перехода на платный тариф.`,
      en: `Channels beyond ${limit} are not deleted, but on the free plan you can publish to only ${limit} channels; the rest wait until you switch to a paid plan.`,
    }[language];
    const texts = [faq(language), offerPrice(language)];
    if (language === 'ru') texts.push(llmsPrice());
    for (const text of texts) {
      expect(text).toContain(rule);
      expect(text).not.toMatch(/выбер|выбира|на ваш выбор|choose|of your choice|you pick/i);
    }
  });

  it.each(languages)('offers a separate plan on request far above the Team limit in %s', (language) => {
    const { channels: limit } = TARIFFS.team;
    const onRequest =
      language === 'ru'
        ? new RegExp(`намного больше ${limit} каналов.*отдельный тариф по запросу`)
        : new RegExp(`far more than ${limit} channels.*separate plan on request`);
    expect(pricing(language)).toMatch(onRequest);
    expect(offerPrice(language)).toMatch(onRequest);
    if (language === 'ru') expect(llmsPrice()).toMatch(onRequest);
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
        ? /Об изменении цен мы заранее сообщаем.*не применяется к уже оплаченному периоду/
        : /price changes in advance.*does not apply to a period already paid for/i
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

describe('client server install page', () => {
  const locale = (language: 'ru' | 'en') => (language === 'ru' ? 'ru-RU' : 'en-US');
  const visibleText = (document: Document) => {
    document.querySelectorAll('script, style').forEach((node) => node.remove());
    return (document.body.textContent || '').replace(/\s+/g, ' ');
  };

  it('has matching, non-empty Russian and English dictionaries', () => {
    const { ru, en } = createInstall().window.__installI18n.translations;

    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
    expect(Object.values(ru).every(Boolean)).toBe(true);
    expect(Object.values(en).every(Boolean)).toBe(true);
  });

  it('binds every translation key in both dictionaries', () => {
    const { document, window } = createInstall();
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
      expect(window.__installI18n.translations.ru[key], `ru.${key}`).toBeTruthy();
      expect(window.__installI18n.translations.en[key], `en.${key}`).toBeTruthy();
    }
  });

  it('serves the Russian copy in the markup for readers without JavaScript', () => {
    const { ru } = createInstall().window.__installI18n.translations;
    const { document } = new JSDOM(installHtml).window;
    const plain = document.createElement('div');
    const nodes = document.querySelectorAll('[data-i18n], [data-i18n-html]');

    expect(nodes.length).toBeGreaterThan(40);
    for (const node of nodes) {
      const key = node.getAttribute('data-i18n') || node.getAttribute('data-i18n-html')!;
      plain.innerHTML = ru[key];
      expect(node.innerHTML, key).toBe(plain.innerHTML);
    }
  });

  it('has its own address, title and description', () => {
    const { document } = createInstall({ locale: 'ru-RU' });

    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      `https://vezdepost.ru${INSTALL_PATH}`
    );
    expect(document.title).toBe('Vezdepost на вашем сервере: установка и поддержка, цены');
    expect(document.querySelector('h1')?.textContent).toBe('Личный контент-конвейер на ваших серверах');
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toContain(
      INSTALL_PRICES.ru[0]
    );
  });

  it.each(['ru', 'en'] as const)('shows the approved prices in %s and no other', (language) => {
    const { document } = createInstall({ locale: locale(language) });
    const prices = (document.querySelector('#prices')?.textContent || '').replace(/\s+/g, ' ');

    for (const price of INSTALL_PRICES[language]) expect(prices).toContain(price);
    expect(
      [...new Set([...prices.matchAll(/(\d[\d ,]*\d) ₽/g)].map((match) => match[1].replace(/[ ,]/g, '')))].sort()
    ).toEqual(['10000', '100000', '90000']);
    expect(prices).toContain(language === 'ru' ? 'разово' : 'one-time');
    // exactly this sum, not "from"
    expect(document.querySelector('[data-i18n="prices.priority.price"]')?.textContent).toBe(
      INSTALL_PRICES[language][2]
    );
    expect(prices).not.toMatch(/(от|from) 100[ ,]000/);
  });

  it.each(['ru', 'en'] as const)('shows no price or term in %s outside the approved ones', (language) => {
    const text = visibleText(createInstall({ locale: locale(language) }).document);
    const description =
      createInstall({ locale: locale(language) }).document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    const amounts = (pattern: RegExp) =>
      [...new Set([...`${text} ${description}`.matchAll(pattern)].map((match) => match[1].replace(/[ ,]/g, '')))].sort();

    // ours and, in the comparison, the monthly prices of the three services
    expect(amounts(/(\d[\d ,]*\d) ₽/g)).toEqual(['10000', '100000', '500', '90000', '990']);
    expect(amounts(/\$(\d+)/g)).toEqual(['29']);
    expect(text).not.toMatch(/\d+\s*(дн|недел|час|day|week|hour)/i);
  });

  it.each([
    ['ru', /будем обновлять|следим, чтобы/, 'поддержка от 10 000 ₽ в месяц'],
    ['en', /keep it updated|keep everything running/, 'support from 10,000 ₽ per month'],
  ] as const)('keeps updates and monitoring in %s apart from the installation', (language, bundled, support) => {
    const { document } = createInstall({ locale: locale(language) });
    const description = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    const lead = document.querySelector('.hero-lead')?.textContent || '';
    const services = createLanding({ locale: locale(language) }).document.querySelector('#services .sub')?.textContent || '';

    for (const text of [document.title, description, lead, services]) expect(text).not.toMatch(bundled);
    for (const text of [description, lead, services]) expect(text).toContain(support);
  });

  it.each(['ru', 'en'] as const)('promises in %s nothing beyond the installation and the two kinds of support', (language) => {
    const { document } = createInstall({ locale: locale(language) });
    const item = (key: string) => document.querySelector(`[data-i18n="${key}"]`)?.textContent;

    expect(visibleText(document)).not.toMatch(/резервн|бэкап|backup|разбираем первыми|handled first|first in line/i);
    expect(item('prices.install.server')).toBe(
      language === 'ru' ? 'Ставим Vezdepost на ваш сервер: адрес и HTTPS.' : 'We install Vezdepost on your server: address and HTTPS.'
    );
    expect(item('prices.priority.human')).toBe(
      language === 'ru' ? 'На вопросы отвечает живой человек.' : 'A real person answers your questions.'
    );
    expect(document.querySelectorAll('#prices .price-card:last-child li')).toHaveLength(3);
  });

  it.each([
    ['ru', ['до пяти каналов и страниц в Telegram, MAX и ВКонтакте', 'Зарубежные площадки подключаем по договорённости', 'Сервер ваш', 'Настройку ИИ-агентов на ваших материалах обсуждаем отдельно']],
    ['en', ['up to five channels and pages on Telegram, MAX and VK', 'Platforms outside Russia are connected by agreement', 'The server is yours', 'Setting up AI agents on your materials is discussed separately']],
  ] as const)('says in %s what the installation price covers', (language, phrases) => {
    const { document } = createInstall({ locale: locale(language) });
    const prices = (document.querySelector('#prices')?.textContent || '').replace(/\s+/g, ' ');

    for (const phrase of phrases) expect(prices).toContain(phrase);
  });

  it.each([
    ['ru', 'сейчас оно бесплатное', /(куп|оформ|приобрет)\S* подписк/i],
    ['en', 'it is free for now', /(buy|get|purchase|take out) a subscription|subscribe to/i],
  ] as const)('says in %s that the cloud is free and sells no subscription', (language, free, subscription) => {
    const text = visibleText(createInstall({ locale: locale(language) }).document);

    expect(text).toContain(free);
    expect(text).not.toMatch(subscription);
  });

  it('names only Telegram, MAX and VK: no other platform in the text, title, meta tags or either dictionary', () => {
    const named = /Instagram|Facebook|Threads|WhatsApp|\bMeta\b|экстремист|extremist/;
    const { ru, en } = createInstall().window.__installI18n.translations;

    // the whole file: head, markup and both dictionaries
    expect(installHtml).not.toMatch(named);
    for (const dictionary of [ru, en]) expect(Object.values(dictionary).join(' ')).not.toMatch(named);
    for (const language of ['ru', 'en'] as const) {
      const { document } = createInstall({ locale: locale(language) });
      const head = [document.title, ...Array.from(document.querySelectorAll('meta[content]')).map((meta) => meta.getAttribute('content'))];
      expect(head.join(' ')).not.toMatch(named);
      expect(createLanding({ locale: locale(language) }).document.querySelector('#services')?.textContent).not.toMatch(named);
    }
    const llms = readFileSync(join(process.cwd(), 'deploy/landing/llms.txt'), 'utf8');
    for (const line of llms.split('\n').filter((row) => row.includes(INSTALL_PATH))) expect(line).not.toMatch(named);
  });

  it.each(['ru', 'en'] as const)('leaves no placeholders in %s', (language) => {
    const text = visibleText(createInstall({ locale: locale(language) }).document);

    expect(text).not.toMatch(/\[[^\]]*\]|\b(TODO|TBD|XXX)\b|\?\?\?/);
  });

  it.each(['ru', 'en'] as const)('dates the competitor prices in %s', (language) => {
    const { document } = createInstall({ locale: locale(language) });
    const compare = (document.querySelector('#compare')?.textContent || '').replace(/\s+/g, ' ');

    expect(compare).toContain(COMPETITORS_CHECKED[language]);
    for (const name of ['SMMplanner', 'SmmBox', 'Postiz', 'Vezdepost']) expect(compare).toContain(name);
    // one basis for every service: the price when paying month by month
    expect(compare).toContain(language === 'ru' ? 'при оплате за один месяц' : 'when you pay for one month');
    expect(compare).not.toMatch(/660|\$23/);
    expect(compare).toContain(language === 'ru' ? 'от 990 ₽ в месяц' : 'from 990 ₽ per month');
    expect(compare).toContain(language === 'ru' ? 'от 500 ₽ в месяц' : 'from 500 ₽ per month');
    expect(compare).toContain(language === 'ru' ? 'от $29 в месяц' : 'from $29 per month');
    expect(compare).toContain(INSTALL_PRICES[language][0]);
  });

  it.each(['ru', 'en'] as const)('names the seller in the %s questions', (language) => {
    const { document } = createInstall({ locale: locale(language) });
    const faq = document.querySelector('#faq')?.textContent || '';

    expect(faq).toContain(language === 'ru' ? 'ИП Федоренко Дмитрий Александрович' : 'D. A. Fedorenko');
    expect(faq).toContain(SELLER_INN);
    expect(faq).toContain(SELLER_OGRNIP);
    expect(faq).toContain(LEGAL_ADDRESS[language]);
  });

  it('asks to write to the same Telegram and MAX contacts as the landing', () => {
    const contacts = Array.from(
      createLanding().document.querySelectorAll('#services .services-cta a[href^="https://"]')
    ).map((link) => link.getAttribute('href'));
    expect(contacts).toHaveLength(2);
    expect(contacts[0]).toBe('https://t.me/FedrBodr');
    expect(contacts[1]).toMatch(/^https:\/\/max\.ru\//);

    const blocks = createInstall().document.querySelectorAll('.cta');
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      expect(Array.from(block.querySelectorAll('a')).map((link) => link.getAttribute('href'))).toEqual(contacts);
    }
  });

  it('sends the services_click goal for both contact buttons', () => {
    const ym = vi.fn();
    const { document } = createInstall({ ym });

    for (const link of document.querySelectorAll<HTMLAnchorElement>('main .cta a')) {
      link.addEventListener('click', (event) => event.preventDefault());
      link.click();
    }

    expect(ym.mock.calls).toEqual(Array(4).fill([110559699, 'reachGoal', 'services_click']));
  });

  it('counts the app link as cta_app_click and the footer Telegram link as tg_footer_click', () => {
    const ym = vi.fn();
    const { document } = createInstall({ ym });

    for (const selector of ['main a[href^="https://app.vezdepost.ru"]', 'footer a[href="https://t.me/FedrBodr"]']) {
      const link = document.querySelector<HTMLAnchorElement>(selector);
      expect(link, selector).not.toBeNull();
      link!.addEventListener('click', (event) => event.preventDefault());
      link!.click();
    }

    expect(ym.mock.calls.map((call) => call[2])).toEqual(['cta_app_click', 'tg_footer_click']);
  });

  it('switches to English, persists the choice and updates the buttons', () => {
    const { document, window } = createInstall({ locale: 'ru-RU' });

    document.querySelector<HTMLButtonElement>('[data-language="en"]')!.click();

    expect(document.documentElement.lang).toBe('en');
    expect(document.querySelector('h1')?.textContent).toBe('A private content pipeline on your own servers');
    expect(window.localStorage.getItem('vezdepost-language')).toBe('en');
    expect(document.querySelector('[data-language="en"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('initializes and reveals the page when storage is unavailable', () => {
    const { document, window } = createInstall({ locale: 'ru-RU', storageThrows: true });

    expect(window.__installI18n.getCurrentLanguage()).toBe('ru');
    expect(document.documentElement.classList.contains('i18n-pending')).toBe(false);
  });

  it('links back to the landing, the policy and the offer', () => {
    const { document } = createInstall();

    for (const href of ['/', '/privacy', '/terms/']) {
      expect(document.querySelector(`footer a[href="${href}"]`), href).not.toBeNull();
    }
  });

  it.each([
    ['ru', 'Личный контент-конвейер на ваших серверах', 'Условия и цены'],
    ['en', 'A private content pipeline on your own servers', 'Terms and prices'],
  ] as const)('is announced in %s in the services block of the landing', (language, title, button) => {
    const { document } = createLanding({ locale: locale(language) });
    const services = document.querySelector('#services')!;

    expect(services.querySelector('h2')?.textContent).toBe(title);
    expect(services.querySelector('.sub')?.textContent).toContain(INSTALL_PRICES[language][0]);
    expect(services.querySelector(`a[href="${INSTALL_PATH}"]`)?.textContent).toBe(button);
    expect(services.querySelectorAll('.services-cta a')).toHaveLength(3);
    expect(services.textContent).not.toMatch(/под ключ|set up for you/);
  });

  it.each([
    ['ru', 'до пяти каналов и страниц в Telegram, MAX и ВКонтакте', 'Настройку ИИ-агентов и зарубежные площадки обсуждаем отдельно', 'от 10 000 ₽ в месяц'],
    ['en', 'up to five channels and pages on Telegram, MAX and VK', 'AI agents and platforms outside Russia are discussed separately', 'from 10,000 ₽ per month'],
  ] as const)('lists in %s under the installation price only what the price covers', (language, channels, separate, support) => {
    const services = createLanding({ locale: locale(language) }).document.querySelector('#services')!;
    const steps = Array.from(services.querySelectorAll('.step')).map((step) => step.textContent || '');

    expect(steps).toHaveLength(4);
    expect(steps.join(' ')).toContain(channels);
    expect(steps.join(' ')).toContain(support);
    // agents, other networks and backups are not part of the installation
    expect(steps.join(' ')).not.toMatch(/агент|agent|и другие|and others|бэкап|резервн|backup|контент-машин|content machine/i);
    expect(steps.join(' ')).not.toMatch(/Ставлю|Подключаю|Настраиваю|\bI (install|connect|set up)\b/);
    expect(services.querySelector('[data-i18n="services.separate"]')?.textContent).toContain(separate);
    expect(services.textContent).not.toMatch(/захожу|\bI check\b/);
  });

  it('keeps the installation prices out of the cloud price section', () => {
    const { document } = createLanding({ locale: 'ru-RU' });

    expect(document.querySelector('#pricing .price-tag')?.textContent).toBe('0 ₽');
    expect(document.querySelector('#pricing')?.textContent).not.toMatch(/90 000|100 000|10 000/);
  });

  // the repository README sends readers to the upstream Postiz setup, there is no guide of our own
  it.each(['ru', 'en'] as const)('offers the open code in %s without promising instructions', (language) => {
    const install = createInstall({ locale: locale(language) }).document;
    for (const key of ['compare.outro', 'faq.self.answer']) {
      const node = install.querySelector(`[data-i18n-html="${key}"]`);
      expect(node?.textContent, key).toContain('AGPL-3.0');
      expect(node?.querySelector('a[href="https://github.com/FedrBodr/vezdepost"]'), key).not.toBeNull();
    }
    const llms = readFileSync(join(process.cwd(), 'deploy/landing/llms.txt'), 'utf8');
    for (const text of [visibleText(install), visibleText(createLanding({ locale: locale(language) }).document), llms]) {
      expect(text).not.toMatch(/инструкци|instructions/i);
    }
  });

  it('is listed in the sitemap and described in llms.txt', () => {
    expect(readFileSync(join(process.cwd(), 'deploy/landing/sitemap.xml'), 'utf8')).toContain(
      `<loc>https://vezdepost.ru${INSTALL_PATH}</loc>\n    <lastmod>${COMPETITORS_CHECKED.iso}</lastmod>`
    );
    const llms = readFileSync(join(process.cwd(), 'deploy/landing/llms.txt'), 'utf8');
    expect(llms).toContain(`(https://vezdepost.ru${INSTALL_PATH})`);
    for (const price of INSTALL_PRICES.ru) expect(llms).toContain(price);
    expect(llms).not.toMatch(/от 100 000/);
    expect(llms).not.toMatch(/резервн|бэкап/);
  });

  it('stores the first touch of a visitor who lands on the page', () => {
    const dom = new JSDOM(installHtml, {
      runScripts: 'outside-only',
      url: `https://vezdepost.ru${INSTALL_PATH}?utm_source=telegram`,
      referrer: 'https://t.me/',
    });
    const script = Array.from(dom.window.document.querySelectorAll('script')).find((node) =>
      (node.textContent || '').includes('vp_first_touch')
    );
    expect(script).toBeDefined();
    dom.window.eval(script!.textContent || '');

    const cookie = decodeURIComponent(dom.window.document.cookie.split('vp_first_touch=')[1] || '');
    expect(JSON.parse(cookie)).toMatchObject({
      src: 'landing',
      path: `${INSTALL_PATH}?utm_source=telegram`,
      utm: { utm_source: 'telegram' },
    });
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

describe('landing passes the chosen language to the app', () => {
  const load = (options: LandingOptions = {}) => {
    const landing = createLanding({ locale: 'en-US', ...options });
    const script = landing.document.querySelector('script#landing-app-lang');
    expect(script).not.toBeNull();
    landing.window.eval(script!.textContent || '');
    return landing;
  };
  const click = (
    { window, document }: ReturnType<typeof load>,
    selector: string
  ) => {
    // jsdom cannot navigate: stop the click after every other handler
    window.addEventListener('click', (event) => event.preventDefault(), {
      once: true,
    });
    const link = document.querySelector<HTMLAnchorElement>(selector)!;
    link.dispatchEvent(
      new window.MouseEvent('click', { bubbles: true, cancelable: true })
    );
    return link.href;
  };
  const choose = ({ document }: ReturnType<typeof load>, language: string) =>
    document
      .querySelector<HTMLButtonElement>(`[data-language="${language}"]`)!
      .click();

  it('adds the language after a manual choice and follows the last one', () => {
    const landing = load();
    choose(landing, 'en');
    expect(click(landing, '[data-i18n="hero.openApp"]')).toBe(
      'https://app.vezdepost.ru/?lang=en'
    );
    choose(landing, 'ru');
    expect(click(landing, '[data-i18n="hero.openApp"]')).toBe(
      'https://app.vezdepost.ru/?lang=ru'
    );
  });

  it('works for the link inside the translated sign-up step', () => {
    const landing = load();
    choose(landing, 'en');
    expect(click(landing, '[data-i18n-html="steps.signup.body"] a')).toBe(
      'https://app.vezdepost.ru/?lang=en'
    );
  });

  it('leaves the address alone when the language was only guessed', () => {
    expect(click(load(), '[data-i18n="hero.openApp"]')).toBe(
      'https://app.vezdepost.ru/'
    );
  });

  it('leaves the address alone after an article in another language', () => {
    // blog.js stores the article language under this key
    const landing = load({ locale: 'ru-RU', storedLanguage: 'en' });
    expect(landing.document.documentElement.lang).toBe('en');
    expect(click(landing, '[data-i18n="hero.openApp"]')).toBe(
      'https://app.vezdepost.ru/'
    );
  });

  it.each([
    ['privacy', createPrivacy],
    ['terms', createTerms],
  ])('remembers the button pressed on /%s/', (_page, create) => {
    const { window, document } = create({ locale: 'ru-RU' });
    expect(window.localStorage.getItem('vezdepost-language-choice')).toBeNull();
    document
      .querySelector<HTMLButtonElement>('[data-language="en"]')!
      .click();
    expect(window.localStorage.getItem('vezdepost-language-choice')).toBe('en');
  });

  it('keeps the parameters of the link', () => {
    const landing = load();
    choose(landing, 'en');
    const link = landing.document.querySelector<HTMLAnchorElement>(
      '[data-i18n="hero.openApp"]'
    )!;
    link.href = 'https://app.vezdepost.ru/?utm_source=vk#top';
    expect(click(landing, '[data-i18n="hero.openApp"]')).toBe(
      'https://app.vezdepost.ru/?utm_source=vk&lang=en#top'
    );
  });

  it('does not touch links to other sites', () => {
    const landing = load();
    choose(landing, 'en');
    const link = landing.document.querySelector<HTMLAnchorElement>(
      '[data-i18n="hero.openApp"]'
    )!;
    link.href = 'https://app.vezdepost.ru.evil.com/';
    expect(click(landing, '[data-i18n="hero.openApp"]')).toBe(
      'https://app.vezdepost.ru.evil.com/'
    );
  });

  it('leaves the link working when storage is unavailable', () => {
    const landing = load({ storageThrows: true });
    choose(landing, 'en');
    expect(click(landing, '[data-i18n="hero.openApp"]')).toBe(
      'https://app.vezdepost.ru/'
    );
  });
});
