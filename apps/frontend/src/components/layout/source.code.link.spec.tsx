// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const variables = vi.hoisted(() => ({ sourceCodeUrl: '' }));

vi.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => variables,
}));
vi.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, fallback: string) => fallback,
}));

import { SourceCodeLink } from './source.code.link';

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

beforeEach(() => {
  cleanup();
  variables.sourceCodeUrl = '';
});

describe('SourceCodeLink', () => {
  it('opens the configured source code in a new tab', () => {
    variables.sourceCodeUrl = 'https://example.test/repo/tree/0123abc';
    render(<SourceCodeLink />);

    const link = screen.getByRole('link', { name: 'Source code' });
    expect(link.getAttribute('href')).toBe(
      'https://example.test/repo/tree/0123abc'
    );
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('keeps the strip around the link out of the click area', () => {
    variables.sourceCodeUrl = 'https://example.test/repo';
    const { container } = render(<SourceCodeLink className="strip" />);
    expect(container.querySelector('a')!.className).not.toContain('strip');
    expect(container.querySelector('.strip a')).not.toBeNull();
  });

  it('renders nothing while the address is not configured', () => {
    const { container } = render(<SourceCodeLink />);
    expect(container.innerHTML).toBe('');
  });

  it('gets the address when the page is served', () => {
    expect(read('apps/frontend/src/app/(app)/layout.tsx')).toContain(
      "sourceCodeUrl={process.env.SOURCE_CODE_URL || ''}"
    );
  });

  it.each([
    'apps/frontend/src/app/(app)/auth/layout.tsx',
    'apps/frontend/src/components/new-layout/layout.component.tsx',
    'apps/frontend/src/components/mobile/mobile.layout.component.tsx',
  ])('is shown by %s', (path) => {
    expect(read(path)).toContain('<SourceCodeLink ');
  });

  it('is translated in every dictionary', () => {
    const locales = 'libraries/react-shared-libraries/src/translation/locales';
    const languages = readdirSync(join(process.cwd(), locales));
    expect(languages.length).toBeGreaterThan(13);
    for (const language of languages) {
      expect(
        JSON.parse(read(`${locales}/${language}/translation.json`)).source_code,
        language
      ).toBeTruthy();
    }
  });
});
