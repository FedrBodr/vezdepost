import { describe, expect, it } from 'vitest';
import { toMaxMessageHtml } from './max.constraints';

describe('toMaxMessageHtml', () => {
  it('separates paragraphs with a blank line', () => {
    expect(toMaxMessageHtml('<p>One</p><p>Two</p>')).toBe('One\n\nTwo');
    expect(toMaxMessageHtml('<p>One<br>same</p><p></p><p>Two</p>')).toBe(
      'One\nsame\n\nTwo'
    );
  });

  it('leaves normalized text as it is', () => {
    const text = 'One\n\n<strong>Two</strong>\n- three &lt;p&gt;\n';
    expect(toMaxMessageHtml(text)).toBe(
      'One\n\n<b>Two</b>\n- three &lt;p&gt;\n'
    );
    expect(toMaxMessageHtml('')).toBe('');
  });
});
