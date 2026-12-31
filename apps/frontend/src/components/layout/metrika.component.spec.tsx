// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetrikaComponent } from './metrika.component';

// vitest compiles JSX of the component to React.createElement
vi.stubGlobal('React', React);

const tags = () => [...document.querySelectorAll<HTMLScriptElement>('script[src*="mc.yandex"]')].map((s) => s.src);

describe('MetrikaComponent', () => {
  afterEach(cleanup);

  it('loads nothing without a counter id', () => {
    render(<MetrikaComponent />);
    expect(document.querySelectorAll('script')).toHaveLength(0);
  });

  it('loads the tag once, also after a remount, and passes no user data', () => {
    // next/script inserts next to an existing script, as on a real page
    document.head.appendChild(document.createElement('script'));
    render(<MetrikaComponent counterId="110559699" />).unmount();
    render(<MetrikaComponent counterId="110559699" />);

    expect(tags()).toEqual(['https://mc.yandex.ru/metrika/tag.js?id=110559699']);
    // inline scripts run in the window of jsdom, not in the vitest global
    const calls = (globalThis as any).jsdom.window.ym.a.map((call: ArrayLike<unknown>) => Array.from(call));
    expect(calls).toEqual([
      [
        110559699,
        'init',
        {
          ssr: true,
          webvisor: true,
          clickmap: true,
          ecommerce: 'dataLayer',
          referrer: document.referrer,
          url: location.href,
          accurateTrackBounce: true,
          trackLinks: true,
        },
      ],
    ]);
  });
});
