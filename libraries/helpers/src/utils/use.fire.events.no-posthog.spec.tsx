// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { usePostHog } from 'posthog-js/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFireEvents } from './use.fire.events';

vi.mock('next-plausible', () => ({ usePlausible: () => vi.fn() }));
vi.mock('@gitroom/frontend/components/layout/user.context', () => ({
  useUser: () => ({ id: 'user-1', email: 'a@example.com', name: 'A' }),
}));

// posthog-js is the real package here and there is no provider, as in the app
describe('product events without PostHog', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('neither throws nor sends or stores anything', () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    vi.stubGlobal('XMLHttpRequest', send);
    navigator.sendBeacon = send;

    const fire = renderHook(() => useFireEvents()).result.current;
    const posthog = renderHook(() => usePostHog()).result.current;
    expect(() =>
      act(() => {
        fire('channel_connect_clicked', { platform: 'max' });
        posthog.reset();
      })
    ).not.toThrow();

    expect(send).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain('ph_');
    expect(Object.keys(localStorage).filter((key) => key.includes('posthog'))).toEqual([]);
    expect(document.querySelectorAll('script')).toHaveLength(0);
  });
});
