// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { DecisionEverywhere, ModalManager, areYouSure } from './new-modal';

afterEach(cleanup);

// The shared Button is compiled with the classic JSX runtime in vitest and
// does not import React itself.
(globalThis as { React?: typeof React }).React = React;

// The decision dialog is shared with desktop: phone-only sizes must sit behind
// the `mobile:` (max-width: 1025px) variant so wide screens keep their look.
describe('decision dialog touch targets', () => {
  const open = async () => {
    render(
      <ModalManager>
        <DecisionEverywhere />
      </ModalManager>
    );
    await act(async () => {
      areYouSure({
        title: 'Удалить?',
        description: 'Пост удалится во всех каналах',
        approveLabel: 'Удалить',
        cancelLabel: 'Отмена',
        destructive: true,
      });
    });
    return screen.getByRole('dialog');
  };

  it('gives the close button and both answers a 44px phone hit area', async () => {
    const dialog = await open();
    const close = within(dialog).getByRole('button', { name: 'Close dialog' });
    expect(close.className).toContain('mobile:min-w-[44px]');
    expect(close.className).toContain('mobile:min-h-[44px]');
    expect(close.className).toContain('end-[20px] top-[20px]');

    for (const name of ['Удалить', 'Отмена']) {
      const button = within(dialog).getByRole('button', { name });
      expect(button.className).toContain('mobile:min-h-[44px]');
      expect(button.className).toContain('h-[40px]');
    }
    expect(
      within(dialog).getByRole('button', { name: 'Удалить' }).className
    ).toContain('!bg-red-800');
  });
});
