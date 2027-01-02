import React from 'react';
import { renderToReadableStream } from 'react-dom/server.browser';
import { describe, expect, it } from 'vitest';
import { useT, useTranslationSettings } from './get.transation.service.client';
import { RequestTranslationProvider } from './request.translation.provider';

const SignUp = () => {
  const t = useT();
  const settings = useTranslationSettings();
  return <p lang={settings.resolvedLanguage}>{t('sign_up', 'Sign Up')}</p>;
};

// Runs in the node environment: the same way the server renders the page.
const html = async (language: string) =>
  new Response(
    await renderToReadableStream(
      <RequestTranslationProvider language={language}>
        <SignUp />
      </RequestTranslationProvider>
    )
  ).text();

describe('RequestTranslationProvider on the server', () => {
  it('renders in the language of the request', async () => {
    expect(await html('ru')).toContain('<p lang="ru">Зарегистрироваться</p>');
    expect(await html('en')).toContain('<p lang="en">Sign Up</p>');
  });

  it('keeps requests in different languages apart', async () => {
    const [russian, english, german] = await Promise.all(
      ['ru', 'en', 'de'].map(html)
    );
    expect(russian).toContain('Зарегистрироваться');
    expect(english).toContain('Sign Up');
    expect(german).toContain('lang="de"');
    expect(german).not.toContain('Sign Up');
  });
});
