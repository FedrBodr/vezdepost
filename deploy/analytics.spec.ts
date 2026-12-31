import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const landingDir = join(root, 'deploy/landing');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const filesOf = (dir: string, pattern: RegExp) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && pattern.test(entry.name))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));

const TRACKERS =
  /google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick|posthog|\bgtag\b|\bGTM-|\bG-NG6Q7F0Z9N\b/i;

const served = filesOf(landingDir, /\.(html|js)$/);
const pages = served.filter((path) => path.endsWith('.html'));
const withoutCounter = ['deploy/landing/privacy/index.html', 'deploy/landing/terms/index.html'];
const measured = pages.filter((path) => !withoutCounter.includes(path));

const load = (path: string) =>
  new JSDOM(read(path), {
    runScripts: 'dangerously',
    url: 'https://vezdepost.ru/?utm_source=test',
    referrer: 'https://ya.ru/',
  }).window;

describe('site analytics', () => {
  it('covers the landing, the install page and the blog in both languages', () => {
    expect(measured).toContain('deploy/landing/index.html');
    expect(measured).toContain('deploy/landing/na-vashih-serverah/index.html');
    expect(measured).toContain('deploy/landing/blog/index.html');
    expect(measured).toContain('deploy/landing/blog/en/index.html');
  });

  it.each(served)('%s has no Google Analytics, GTM or PostHog', (path) => {
    expect(read(path)).not.toMatch(TRACKERS);
  });

  it.each(measured)('%s loads Yandex Metrika exactly once', (path) => {
    const window = load(path);
    const sources = [...window.document.querySelectorAll('script[src*="mc.yandex"]')].map((script) =>
      script.getAttribute('src')
    );
    expect(sources).toEqual(['https://mc.yandex.ru/metrika/tag.js?id=110559699']);
    // the stub queues calls until tag.js arrives
    expect((window as any).ym.a.map((call: ArrayLike<unknown>) => Array.from(call))).toEqual([
      [
        110559699,
        'init',
        {
          ssr: true,
          webvisor: true,
          clickmap: true,
          ecommerce: 'dataLayer',
          referrer: 'https://ya.ru/',
          url: 'https://vezdepost.ru/?utm_source=test',
          accurateTrackBounce: true,
          trackLinks: true,
        },
      ],
    ]);
  });

  it.each(withoutCounter)('%s stays without a counter', (path) => {
    expect(read(path)).not.toContain('mc.yandex');
  });

  it('queues a goal clicked before tag.js has loaded', () => {
    const window = load('deploy/landing/index.html');
    const link = window.document.querySelector<HTMLAnchorElement>('a[href^="https://app.vezdepost.ru"]')!;
    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    expect(Array.from((window as any).ym.a.at(-1))).toEqual([110559699, 'reachGoal', 'cta_app_click']);
  });
});

describe('app analytics', () => {
  it('has no code that starts PostHog or loads Google tags', () => {
    const sources = ['apps/frontend/src', 'libraries'].flatMap((dir) =>
      filesOf(join(root, dir), /\.(ts|tsx)$/).filter((path) => !/node_modules|\.spec\./.test(path))
    );
    expect(sources.length).toBeGreaterThan(100);
    for (const path of sources) {
      expect(read(path), path).not.toMatch(
        /posthog\.init\(|<PostHogProvider|googletagmanager\.com|google-analytics\.com|['"]\/g\.js['"]/
      );
    }
  });

  it('ignores the old variables wherever they are still set', () => {
    for (const path of [
      'docker-compose.override.yaml',
      'Dockerfile.vezdepost',
      '.github/workflows/vezdepost-image.yml',
      '.env.example',
    ]) {
      expect(read(path), path).not.toMatch(/POSTHOG|GOOGLE_ANALYTICS|GTM/);
    }
  });

  it('counts the app in the same Metrika counter as the site', () => {
    expect(read('docker-compose.override.yaml')).toContain("YANDEX_METRIKA_ID: '110559699'");
    expect(read('.env.example')).toContain('YANDEX_METRIKA_ID=""');
    expect(read('apps/frontend/src/app/(app)/layout.tsx')).toContain(
      '<MetrikaComponent counterId={process.env.YANDEX_METRIKA_ID} />'
    );
  });

  it('turns off the PostHog telemetry built into Mastra', () => {
    expect(read('docker-compose.override.yaml')).toContain("MASTRA_TELEMETRY_DISABLED: '1'");
  });
});

describe('privacy policy', () => {
  it.each([
    ['ru', /Яндекс Метрик/, /Вебвизор/],
    ['en', /Yandex Metrica/, /Session Replay/],
  ])('names the analytics in use (%s)', (language, service, replay) => {
    const window = load('deploy/landing/privacy/index.html') as any;
    window.__privacyI18n.applyLanguage(language);
    const text = window.document.querySelector('#cookies').textContent;
    expect(text).toMatch(service);
    expect(text).toMatch(replay);
  });
});
