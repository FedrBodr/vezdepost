// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const variables = vi.hoisted(() => ({
  backendUrl: 'https://app.example.test/api',
  frontEndUrl: 'https://app.example.test',
  mcpUrl: '',
}));
vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => variables,
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));

import { PostizDocsLink, PostizDocsNote } from './postiz.docs';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

afterEach(() => {
  cleanup();
  variables.mcpUrl = '';
});

describe('the link to the documentation', () => {
  it.each([
    ['api', 'https://docs.postiz.com/public-api/introduction'],
    ['oauth', 'https://docs.postiz.com/public-api/oauth'],
    ['mcp', 'https://docs.postiz.com/mcp/introduction'],
  ] as const)('says whose documentation %s is', (page, href) => {
    render(<PostizDocsLink page={page} />);
    const link = screen.getByRole('link', { name: 'Postiz documentation' });
    expect(link.getAttribute('href')).toBe(href);
    expect(link.getAttribute('target')).toBe('_blank');
  });
});

describe('the note next to the link', () => {
  const addresses = () =>
    screen.getAllByRole('listitem').map((item) => item.textContent);

  it('warns where the key goes and gives our addresses', () => {
    const { container } = render(<PostizDocsNote page="oauth" />);
    expect(container.textContent).toContain('Vezdepost is a fork of Postiz');
    expect(container.textContent).toContain(
      'otherwise your key goes to the Postiz server'
    );
    expect(addresses()).toEqual([
      'https://api.postiz.com → https://app.example.test/api',
      'https://platform.postiz.com → https://app.example.test',
    ]);
  });

  it('takes the MCP address from the settings, then from the server', () => {
    render(<PostizDocsNote page="mcp" />);
    expect(addresses()).toEqual([
      'https://mcp.postiz.com → https://app.example.test/api',
    ]);
    cleanup();
    variables.mcpUrl = 'https://mcp.example.test';
    render(<PostizDocsNote page="mcp" />);
    expect(addresses()).toEqual([
      'https://mcp.postiz.com → https://mcp.example.test',
    ]);
  });

  it.each([
    ['developer/developer.component.tsx', ['oauth', 'oauth']],
    ['onboarding/onboarding.modal.tsx', ['api']],
    ['public-api/public.component.tsx', ['mcp', 'api']],
  ])('goes with every link of %s', (file, pages) => {
    const source = read(`apps/frontend/src/components/${file}`);
    const used = (name: string) =>
      [...source.matchAll(new RegExp(`<${name}\\s+page="(\\w+)"`, 'g'))].map(
        (match) => match[1]
      );
    expect(used('PostizDocsLink')).toEqual(pages);
    expect(used('PostizDocsNote')).toEqual(pages);
  });

  it('is written in both languages', () => {
    for (const language of ['en', 'ru']) {
      const texts = JSON.parse(
        read(
          `libraries/react-shared-libraries/src/translation/locales/${language}/translation.json`
        )
      );
      for (const key of [
        'postiz_documentation',
        'postiz_documentation_note',
        'postiz_documentation_addresses',
      ]) {
        expect(texts[key], `${language} ${key}`).toContain('Postiz');
      }
    }
  });
});
