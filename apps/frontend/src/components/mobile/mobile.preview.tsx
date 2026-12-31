'use client';

import React, {
  FC,
  MouseEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import clsx from 'clsx';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { sanitizePostContent } from '@gitroom/helpers/utils/sanitize.post.content';
import {
  PreviewChannel,
  PreviewNote,
  quickPostPreview,
} from '@gitroom/frontend/components/mobile/quick.post.preview';
import type { QuickPostMedia } from '@gitroom/frontend/components/mobile/quick.post.request';

const usePreviewNote = () => {
  const t = useT();
  return (note: PreviewNote) => {
    switch (note) {
      case 'bold-plain':
        return t(
          'mobile_preview_bold_plain',
          'Жирный здесь не поддерживается: выйдет обычный текст.'
        );
      case 'bold-symbols':
        return t(
          'mobile_preview_bold_symbols',
          'Жирными выйдут только латиница и цифры (кроме ссылок, упоминаний и хэштегов), остальной текст — обычным.'
        );
      case 'italic-plain':
        return t(
          'mobile_preview_italic_plain',
          'Курсив здесь не поддерживается: выйдет обычный текст.'
        );
      case 'bold-italic-plain':
        return t(
          'mobile_preview_bold_italic_plain',
          'Жирный и курсив здесь не поддерживаются: выйдет обычный текст.'
        );
      case 'link-with-address':
        return t(
          'mobile_preview_link_with_address',
          'Ссылка выйдет так: текст — адрес.'
        );
      case 'link-address-only':
        return t(
          'mobile_preview_link_address_only',
          'Вместо текста ссылки выйдет её адрес.'
        );
      case 'link-text-only':
        return t(
          'mobile_preview_link_text_only',
          'Адрес ссылки не выйдет, останется только её текст.'
        );
      case 'raw-urls-removed':
        return t(
          'mobile_preview_raw_urls_removed',
          'Адреса сайтов из текста будут убраны.'
        );
      case 'list-dashes':
        return t(
          'mobile_preview_list_dashes',
          'Список выйдет строками с дефисом.'
        );
      case 'numbers-lost':
        return t(
          'mobile_preview_numbers_lost',
          'Номера в списке не сохранятся: будут дефисы.'
        );
      case 'markup-source':
        return t(
          'mobile_preview_markup_source',
          'Показан текст с разметкой: площадка сама превратит её в оформление.'
        );
      case 'text-after-media':
        return t(
          'mobile_preview_text_after_media',
          'Текст длинный для подписи: сначала выйдет медиа, потом текст отдельным сообщением.'
        );
      case 'media-rejected':
        return t(
          'mobile_preview_media_rejected',
          'Канал не принимает такие вложения.'
        );
    }
  };
};

// A tap on a link must not leave the unsent post.
const keepOnPage = (event: MouseEvent) => {
  if ((event.target as Element).closest('a')) {
    event.preventDefault();
  }
};

/** The quick post as each selected channel will publish it. */
export const MobilePreview: FC<{
  html?: string;
  media: QuickPostMedia[];
  channels: PreviewChannel[];
  /** Height of what the preview replaces. */
  minHeight?: number;
}> = ({ html, media, channels, minHeight = 0 }) => {
  const t = useT();
  const noteText = usePreviewNote();
  const [chosen, setChosen] = useState<string | null>(null);
  const channel = channels.find(({ id }) => id === chosen) || channels[0];
  const preview = useMemo(
    () => (channel ? quickPostPreview(channel, { html, media }) : null),
    [channel, html, media]
  );

  // Grows with the tallest tab and never shrinks while it is open: the
  // buttons under it must not move away from the finger.
  const root = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(minHeight);
  useLayoutEffect(() => {
    const shown = root.current?.offsetHeight || 0;
    if (shown > height) {
      setHeight(shown);
    }
  });

  if (!channel || !preview) {
    return (
      <div ref={root} style={{ minHeight: height }}>
        <div className="min-h-[120px] rounded-[12px] bg-newBgColorInner p-[12px] text-[15px] text-textItemBlur">
          {t(
            'mobile_preview_no_channel',
            'Выберите канал ниже, чтобы увидеть пост.'
          )}
        </div>
      </div>
    );
  }

  const { value, notes, counter, messages } = preview;
  // Block markup brings its own spacing; without it the line breaks in the
  // text are what the platform shows.
  const hasBlocks = preview.html && /<(?:p|ul|ol|h[1-6])\b/.test(value);
  const bodyClass = clsx(
    'text-[16px] text-newTextColor break-words [overflow-wrap:anywhere]',
    '[&_a]:underline [&_img]:hidden',
    '[&_ul]:list-disc [&_ol]:list-decimal [&_ul]:ps-[20px] [&_ol]:ps-[20px]',
    '[&>*+*]:mt-[1em]',
    hasBlocks ? 'whitespace-normal' : 'whitespace-pre-wrap'
  );

  return (
    <div
      ref={root}
      style={{ minHeight: height }}
      className="flex flex-col gap-[8px]"
    >
      <div
        role="tablist"
        aria-label={t('mobile_preview_channels', 'Каналы')}
        className="flex flex-wrap gap-[8px]"
      >
        {channels.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === channel.id}
            onClick={() => setChosen(item.id)}
            className={clsx(
              'flex items-center gap-[6px] max-w-full h-[44px] px-[12px] rounded-[10px] text-[14px] font-[600]',
              item.id === channel.id
                ? 'bg-boxFocused text-textItemFocused'
                : 'bg-newBgColorInner text-textItemBlur'
            )}
          >
            <img
              src={`/icons/platforms/${item.identifier}.png`}
              alt=""
              className="w-[20px] h-[20px] shrink-0 rounded-full"
            />
            <span className="truncate">{item.name}</span>
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        aria-label={channel.name}
        className="min-h-[120px] rounded-[12px] bg-newBgColorInner p-[12px]"
      >
        {!value.trim() ? (
          <div className="text-[15px] text-textItemBlur">
            {t('mobile_preview_empty', 'Текста пока нет.')}
          </div>
        ) : preview.html ? (
          <div className="flex flex-col gap-[12px]">
            {(messages || [value]).map((message, index) => (
              <div
                key={index}
                dir="auto"
                data-testid="preview-text"
                className={clsx(
                  bodyClass,
                  index > 0 && 'border-t border-newColColor pt-[12px]'
                )}
                onClick={keepOnPage}
                dangerouslySetInnerHTML={{
                  __html: sanitizePostContent(message),
                }}
              />
            ))}
          </div>
        ) : (
          <div dir="auto" data-testid="preview-text" className={bodyClass}>
            {value}
          </div>
        )}
      </div>
      {messages && (
        <div role="status" className="text-[13px] text-amber-400">
          {t(
            'mobile_preview_text_split',
            'Текст длиннее одного сообщения: уйдёт {{messages}} сообщениями подряд, медиа — в первом.',
            { messages: messages.length }
          )}
        </div>
      )}
      {notes.map((note) => (
        <div key={note} className="text-[13px] text-amber-400">
          {noteText(note)}
        </div>
      ))}
      {counter && (
        <div
          className={clsx(
            'text-[13px]',
            counter.exceeded ? 'text-red-400' : 'text-textItemBlur'
          )}
        >
          {`${counter.measured.toLocaleString(
            'ru-RU'
          )} / ${counter.max.toLocaleString('ru-RU')}`}
          {counter.exceeded &&
            ` — ${t(
              'mobile_preview_too_long',
              'слишком длинный текст, пост не выйдет'
            )}`}
        </div>
      )}
    </div>
  );
};
