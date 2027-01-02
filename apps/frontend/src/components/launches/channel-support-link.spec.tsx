// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VariableContextComponent } from '@gitroom/react/helpers/variable.context';
import { ChannelSupportLink } from './channel-support-link';

// vitest compiles JSX of the context to React.createElement
vi.stubGlobal('React', React);

const requestClicked = vi.fn();

vi.mock('./channel-connect.analytics', () => ({
  useChannelConnectAnalytics: () => ({ requestClicked }),
}));

vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT:
    () =>
    (
      _key: string,
      fallback: string | { defaultValue: string; platform?: string }
    ) => {
      if (typeof fallback === 'string') return fallback;
      return fallback.defaultValue.replace(
        '{{platform}}',
        fallback.platform ?? ''
      );
    },
}));

describe('ChannelSupportLink', () => {
  beforeEach(() => {
    requestClicked.mockReset();
  });

  it('uses a provider-specific subject and tracks its identifier', () => {
    render(
      <ChannelSupportLink platform="x" source="connection_error">
        Contact support
      </ChannelSupportLink>
    );
    const link = screen.getByRole('link', { name: 'Contact support' });
    expect(link.getAttribute('href')).toBe(
      `mailto:fedrbodr@gmail.com?subject=${encodeURIComponent(
        "Can't connect X in Vezdepost"
      )}`
    );
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    expect(requestClicked).toHaveBeenCalledWith('x', 'connection_error');
  });

  it('uses the missing-platform subject and tracks an unspecified platform', () => {
    render(
      <ChannelSupportLink source="channel_picker" className="underline">
        Request a platform
      </ChannelSupportLink>
    );
    const link = screen.getByRole('link', { name: 'Request a platform' });
    expect(link.classList.contains('underline')).toBe(true);
    expect(link.getAttribute('href')).toBe(
      `mailto:fedrbodr@gmail.com?subject=${encodeURIComponent(
        'Request a new platform in Vezdepost'
      )}`
    );
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    expect(requestClicked).toHaveBeenCalledWith(
      'unspecified',
      'channel_picker'
    );
  });

  it.each([
    ['', 'mailto:fedrbodr@gmail.com?subject=Request%20a', null],
    [
      'mailto:help@example.test',
      'mailto:help@example.test?subject=Request%20a',
      null,
    ],
    [
      'mailto:help@example.test?cc=b@example.test',
      'mailto:help@example.test?cc=b@example.test&subject=Request%20a',
      null,
    ],
    ['https://example.test/help', 'https://example.test/help', '_blank'],
  ])('with SUPPORT_URL "%s" opens %s', (supportUrl, href, target) => {
    cleanup();
    render(
      <VariableContextComponent {...({ supportUrl } as any)}>
        <ChannelSupportLink source="channel_picker">Write</ChannelSupportLink>
      </VariableContextComponent>
    );
    const link = screen.getByRole('link', { name: 'Write' });
    expect(link.getAttribute('href')).toBe(
      href.replace(
        'Request%20a',
        encodeURIComponent('Request a new platform in Vezdepost')
      )
    );
    expect(link.getAttribute('target')).toBe(target);
  });

  it('does not let analytics failures escape the mail link click', () => {
    requestClicked.mockImplementationOnce(() => {
      throw new Error('analytics unavailable');
    });
    render(
      <ChannelSupportLink platform="x" source="connection_error">
        Failure-safe contact
      </ChannelSupportLink>
    );
    const link = screen.getByRole('link', { name: 'Failure-safe contact' });
    link.addEventListener('click', (event) => event.preventDefault());

    expect(() => fireEvent.click(link)).not.toThrow();
    expect(requestClicked).toHaveBeenCalledWith('x', 'connection_error');
  });
});
