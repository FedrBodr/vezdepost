import { describe, expect, it } from 'vitest';
import { stripHtmlValidation } from './strip.html.validation';

describe('stripHtmlValidation line breaks', () => {
  it('turns a break inside a paragraph into a newline for plain text', () => {
    expect(
      stripHtmlValidation('normal', '<p>One<br>Two</p><p>Three</p>', true)
    ).toBe('One\nTwo\nThree');
  });

  it('keeps the break tag in html output', () => {
    expect(stripHtmlValidation('html', '<p>One<br>Two</p>')).toBe(
      '<p>One<br>Two</p>'
    );
  });

  it('leaves text without breaks untouched', () => {
    expect(stripHtmlValidation('normal', '<p>One</p><p>Two</p>', true)).toBe(
      'One\nTwo'
    );
  });

  it('keeps bold and underline that span a break', () => {
    const bold = (text: string) =>
      stripHtmlValidation('normal', `<p><strong>${text}</strong></p>`, true);
    const underline = (text: string) =>
      stripHtmlValidation('normal', `<p><u>${text}</u></p>`, true);

    expect(bold('One')).not.toBe('One');
    expect(
      stripHtmlValidation('normal', '<p><strong>One<br>Two</strong></p>', true)
    ).toBe(`${bold('One')}\n${bold('Two')}`);
    expect(
      stripHtmlValidation('normal', '<p><u>One<br>Two</u></p>', true)
    ).toBe(`${underline('One')}\n${underline('Two')}`);
  });
});
