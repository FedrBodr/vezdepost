// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18next from '@gitroom/react/translation/i18next';
import { HtmlComponent } from './html.component';

const dir = () => document.documentElement.getAttribute('dir');

describe('HtmlComponent', () => {
  beforeEach(async () => {
    await i18next.changeLanguage('ru');
  });
  afterEach(cleanup);

  it('keeps the direction of the server while the language is loading', () => {
    // what i18next answers before it knows the language
    const spy = vi.spyOn(i18next, 'dir').mockReturnValue('rtl');
    document.documentElement.setAttribute('dir', 'ltr');
    render(<HtmlComponent />);
    expect(dir()).toBe('ltr');
    spy.mockRestore();
  });

  it('turns the page with the language', async () => {
    document.documentElement.setAttribute('dir', 'ltr');
    render(<HtmlComponent />);
    await act(async () => void (await i18next.changeLanguage('he')));
    expect(dir()).toBe('rtl');
    await act(async () => void (await i18next.changeLanguage('ru')));
    expect(dir()).toBe('ltr');
  });
});
