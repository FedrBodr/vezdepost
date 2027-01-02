import React from 'react';
import { renderToReadableStream } from 'react-dom/server.browser';
import { expect, it } from 'vitest';
import { RequestTranslationProvider } from '@gitroom/react/translation/request.translation.provider';
import { LanguageComponent } from './language.component';

it.each([
  ['ru', 'ru.svg', 'Сменить язык'],
  ['en', 'gb.svg', 'Change Language'],
])('shows the flag of %s in the first answer', async (language, flag, label) => {
  const html = await new Response(
    await renderToReadableStream(
      <RequestTranslationProvider language={language}>
        <LanguageComponent />
      </RequestTranslationProvider>
    )
  ).text();
  expect(html.toLowerCase()).toContain(flag);
  expect(html).toContain(label);
});
