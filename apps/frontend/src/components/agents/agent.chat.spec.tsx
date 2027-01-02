// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { Markdown } from '@copilotkit/react-ui';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@gitroom/frontend/components/agents/agent', () => ({
  MediaPortal: (): null => null,
  PropertiesContext: React.createContext({ properties: [] }),
}));
vi.mock('@gitroom/frontend/components/agents/agent.input', () => ({
  Input: (): null => null,
}));
vi.mock('@gitroom/frontend/components/new-launch/add.edit.modal', () => ({
  AddEditModal: (): null => null,
}));
vi.mock('@gitroom/frontend/components/layout/new-modal', () => ({
  useModals: () => ({ openModal: vi.fn() }),
}));

import { Message } from './agent.chat';

const show = (content: any) =>
  render(
    <Message
      message={{ id: '1', role: 'user', content }}
      rawData={undefined}
      ImageRenderer={(): null => null}
    />
  ).container.firstElementChild!;

const attributes = (element: Element) =>
  Array.from(element.querySelectorAll('*')).flatMap((p) =>
    p.getAttributeNames()
  );

beforeEach(cleanup);

describe('a message of the user', () => {
  it('shows markup as text', () => {
    const text = 'a <b class="x">bold</b> & \'quoted\' &lt;i&gt; word';
    const message = show(text);
    expect(message.textContent).toBe(text);
    expect(message.children).toHaveLength(0);
  });

  it('shows the text parts of a message as text', () => {
    const message = show([
      { type: 'text', text: '<b>one</b>' },
      { type: 'text', text: ' two' },
    ]);
    expect(message.textContent).toBe('<b>one</b> two');
    expect(message.children).toHaveLength(0);
  });

  it('shows the attached pictures and videos', () => {
    const message = show(
      'Hello\n[--Media--]Image: https://a.test/1.png?a=1&b=2\nVideo: https://a.test/2.mp4\nImage: https://a.test/3.png\n[--Media--]\n'
    );
    const media = message.querySelector('.flex.justify-center')!;
    expect(
      Array.from(media.children).map((p) => p.tagName.toLowerCase())
    ).toEqual(['img', 'video', 'img']);
    expect(
      Array.from(media.querySelectorAll('img')).map((p) =>
        p.getAttribute('src')
      )
    ).toEqual(['https://a.test/1.png?a=1&b=2', 'https://a.test/3.png']);
    expect(media.querySelector('video')!.hasAttribute('controls')).toBe(true);
    expect(media.querySelector('video')!.getAttribute('src')).toBe(
      'https://a.test/2.mp4'
    );
    expect(message.textContent).toContain('Hello');
    expect(message.textContent).not.toContain('[--Media--]');
  });

  it('shows one picture or video for one line', () => {
    const message = show(
      '[--Media--]Video: https://a.test/a Image: https://a.test/b title=c d.mp4\n[--Media--]\n'
    );
    expect(message.querySelectorAll('video')).toHaveLength(1);
    expect(message.querySelectorAll('img')).toHaveLength(0);
    expect(message.querySelector('video')!.getAttribute('src')).toBe(
      'https://a.test/a Image: https://a.test/b title=c d.mp4'
    );
    expect(attributes(message).sort()).toEqual([
      'class',
      'class',
      'controls',
      'src',
    ]);
  });

  it('keeps the address of a picture whole', () => {
    const message = show('Image: https://a.test/a" title="b.png\n');
    const image = message.querySelector('img')!;
    expect(image.getAttribute('src')).toBe('https://a.test/a" title="b.png');
    expect(image.getAttributeNames().sort()).toEqual(['class', 'src']);
  });

  it('shows an address that is not http as text', () => {
    const message = show('Image: data:image/png;base64,AA\n');
    expect(message.querySelector('img')).toBeNull();
    expect(message.textContent).toBe('Image: data:image/png;base64,AA\n');
  });

  it('hides the list of channels', () => {
    const message = show(
      'Hello\n[--integrations--]\nUse the following social media platforms: [{"project":"<b>Shop</b>"}]\n[--integrations--]'
    );
    expect(message.textContent).toBe('Hello\n');
    expect(message.children).toHaveLength(0);
  });

  it('shows markup in the rest of the list of channels as text', () => {
    const message = show(
      '[--integrations--]\n[{"project":"[--integrations--]<b>Shop</b>"}]\n[--integrations--]'
    );
    expect(message.querySelector('b')).toBeNull();
    expect(message.textContent).toContain('<b>Shop</b>');
  });
});

describe('an answer of the assistant', () => {
  it('keeps only formatting, pictures and links', () => {
    const { container } = render(
      <Markdown
        content={
          '**bold** ![p](https://a.test/1.png) [link](javascript:void) <img src="https://a.test/2.png" onerror="void 0"> <iframe srcdoc="<b>x</b>"></iframe>\n\n<script>void 0</script>'
        }
      />
    );
    expect(container.querySelector('strong')!.textContent).toBe('bold');
    expect(container.querySelectorAll('img')).toHaveLength(2);
    expect(container.querySelector('iframe, script')).toBeNull();
    expect(container.querySelector('a')!.getAttribute('href') || '').toBe('');
    expect(attributes(container)).not.toContain('onerror');
  });
});
