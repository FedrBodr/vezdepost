'use client';

import { useCallback } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import {
  compressImage,
  sizeProblem,
  typeProblem,
} from '@gitroom/frontend/components/mobile/image.compression';
import {
  processingErrorCode,
  waitForMedia,
} from '@gitroom/react/helpers/wait.for.media';

const PROCESSING_ERRORS: Record<string, string> = {
  TOO_LARGE: 'Видео MOV больше 500 МБ — сократите его или пришлите MP4',
  TOO_LONG: 'Видео MOV длиннее 5 минут — сократите его или пришлите MP4',
  INVALID: 'Не удалось прочитать видео: файл повреждён',
  TOO_HEAVY: 'Ролик слишком тяжёлый: уменьшите разрешение или длину',
  INTERRUPTED:
    'Сервер перезапустился и не успел обработать видео — загрузите его ещё раз',
  BUSY: 'Сейчас обрабатывается много видео — попробуйте через несколько минут',
};

/**
 * Compresses when useful, uploads to the media library, returns {id, path}.
 * `onProcessing` tells that the server has to convert the video first; aborting
 * the signal during that cancels the upload, which then resolves to null.
 */
export const useMobileUpload = () => {
  const fetch = useFetch();
  return useCallback(
    async (
      original: File,
      onProcessing?: () => void,
      signal?: AbortSignal
    ) => {
      const unsupported = typeProblem(original);
      if (unsupported) {
        throw new Error(unsupported);
      }
      const file = await compressImage(original);
      const problem = sizeProblem(file);
      if (problem) {
        throw new Error(problem);
      }
      const formData = new FormData();
      formData.append('file', file, file.name);
      const response = await fetch('/media/upload-simple', {
        method: 'POST',
        body: formData,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          typeof body?.message === 'string'
            ? body.message
            : 'Не удалось загрузить файл'
        );
      }
      let data = await response.json();
      if (data.status === 'processing') {
        onProcessing?.();
        data = await waitForMedia(fetch, data, {
          isActive: () => !signal?.aborted,
        });
        if (signal?.aborted && data.status !== 'ready') {
          return null;
        }
      }
      if (data.status === 'failed' || data.status === 'processing') {
        throw new Error(
          PROCESSING_ERRORS[processingErrorCode(data.processingError)] ||
            'Не удалось обработать видео — попробуйте ещё раз или пришлите MP4'
        );
      }
      return { id: data.id as string, path: data.path as string };
    },
    [fetch]
  );
};
