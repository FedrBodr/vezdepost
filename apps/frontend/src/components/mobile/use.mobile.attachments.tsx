'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import type { QuickPostMedia } from '@gitroom/frontend/components/mobile/quick.post.request';
import {
  UploadPhase,
  useMobileUpload,
} from '@gitroom/frontend/components/mobile/use.mobile.upload';

export type PendingFile = {
  key: string;
  phase: 'waiting' | UploadPhase;
  percent: number;
  /** Known from the moment the server starts converting the video. */
  mediaId?: string;
};
export type AttachmentError = { key: string; message: string };

/**
 * Files on their way into the post. They are sent one by one, so they arrive
 * in the order they were picked; each can be cancelled on its own.
 */
export const useMobileAttachments = (
  onReady: (media: QuickPostMedia) => void
) => {
  const t = useT();
  const { upload, resume: resumeUpload } = useMobileUpload();
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [errors, setErrors] = useState<AttachmentError[]>([]);
  const controllers = useRef(new Map<string, AbortController>());
  const queue = useRef<Promise<void>>(Promise.resolve());
  const lastKey = useRef(0);
  const ready = useRef(onReady);
  useEffect(() => {
    ready.current = onReady;
  }, [onReady]);

  const start = useCallback((file: Omit<PendingFile, 'key'>) => {
    const key = `file-${++lastKey.current}`;
    const controller = new AbortController();
    controllers.current.set(key, controller);
    setPending((list) => [...list, { ...file, key }]);
    return { key, signal: controller.signal };
  }, []);

  const change = useCallback(
    (key: string, patch: Partial<PendingFile>) =>
      setPending((list) =>
        list.map((file) => (file.key === key ? { ...file, ...patch } : file))
      ),
    []
  );

  const drop = useCallback((key: string) => {
    controllers.current.delete(key);
    setPending((list) => list.filter((file) => file.key !== key));
  }, []);

  const finish = useCallback(
    async (
      key: string,
      prefix: string,
      work: () => Promise<QuickPostMedia | null>
    ) => {
      try {
        const media = await work();
        if (media) {
          ready.current(media);
        }
      } catch (error) {
        const message = `${prefix}${(error as Error).message}`;
        setErrors((list) => [...list, { key, message }]);
      } finally {
        drop(key);
      }
    },
    [drop]
  );

  const add = useCallback(
    (files: File[]) => {
      if (!files.length) {
        return;
      }
      setErrors([]);
      files.forEach((file, index) => {
        const { key, signal } = start({ phase: 'waiting', percent: 0 });
        // The name Android gives a file says nothing; its place does.
        const prefix =
          files.length > 1
            ? `${t('mobile_file_number', 'File')} ${index + 1} ${t(
                'mobile_file_number_of',
                'of'
              )} ${files.length}: `
            : '';
        queue.current = queue.current.then(() =>
          signal.aborted
            ? undefined
            : finish(key, prefix, () =>
                upload(file, {
                  signal,
                  onPhase: (phase, percent) => change(key, { phase, percent }),
                  onProcessing: (mediaId) => change(key, { mediaId }),
                })
              )
        );
      });
    },
    [change, finish, start, t, upload]
  );

  const resume = useCallback(
    (mediaId: string) => {
      const { key, signal } = start({
        phase: 'processing',
        percent: 100,
        mediaId,
      });
      void finish(key, '', () => resumeUpload(mediaId, signal));
    },
    [finish, resumeUpload, start]
  );

  const cancel = useCallback(
    (key: string) => {
      controllers.current.get(key)?.abort();
      drop(key);
    },
    [drop]
  );

  const cancelProcessing = useCallback(
    () =>
      pending
        .filter(({ phase }) => phase === 'processing')
        .forEach(({ key }) => cancel(key)),
    [cancel, pending]
  );

  const cancelAll = useCallback(
    () => [...controllers.current.keys()].forEach(cancel),
    [cancel]
  );

  const clearErrors = useCallback(() => setErrors([]), []);

  return useMemo(
    () => ({
      pending,
      errors,
      add,
      resume,
      cancel,
      cancelProcessing,
      cancelAll,
      clearErrors,
    }),
    [
      pending,
      errors,
      add,
      resume,
      cancel,
      cancelProcessing,
      cancelAll,
      clearErrors,
    ]
  );
};
