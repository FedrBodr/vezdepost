'use client';

import React, { FC, useCallback, useEffect, useRef, useState } from 'react';
import { Web3ProviderInterface } from '@gitroom/frontend/components/launches/web3/web3.provider.interface';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { timer } from '@gitroom/helpers/utils/timer';
import { Button } from '@gitroom/react/form/button';
import copy from 'copy-to-clipboard';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  buildMaxBotUrl,
  buildMaxConnectCommand,
  MaxConnectionResponse,
} from './max.connection';

type MaxDestination = 'group' | 'channel';
type MaxConnectionState =
  | MaxConnectionResponse['status']
  | 'sent_to_dialog'
  | 'server_error'
  | 'expired';

const POLLING_INTERVAL_MS = 2_000;
// Adding the bot, its permissions and the post take a person several minutes.
const POLLING_TIMEOUT_MS = 15 * 60_000;
// Longer than the server itself waits for MAX.
const REQUEST_TIMEOUT_MS = 30_000;

export const MaxProvider: FC<Web3ProviderInterface> = ({
  onComplete,
  nonce,
}) => {
  const { maxBotName } = useVariables();
  const fetch = useFetch();
  const toaster = useToaster();
  const t = useT();
  const attempt = useRef(0);
  const [destination, setDestination] = useState<MaxDestination>();
  const [status, setStatus] = useState<MaxConnectionState>('waiting');
  const [isPolling, setIsPolling] = useState(false);

  useEffect(
    () => () => {
      attempt.current += 1;
    },
    []
  );

  const check = useCallback(async (): Promise<
    Pick<MaxConnectionResponse, 'chatId'> & { status: MaxConnectionState }
  > => {
    try {
      const params = new URLSearchParams({ word: nonce });
      const response: Response | void = await Promise.race([
        fetch(`/integrations/max/updates?${params}`),
        timer(REQUEST_TIMEOUT_MS).then(() => undefined),
      ]);
      if (!response) {
        return { status: 'server_error' };
      }
      if (response.status === 403) {
        return { status: 'expired' };
      }
      if (!response.ok) {
        return { status: 'server_error' };
      }
      const data: MaxConnectionResponse = await response.json();
      return data.status === 'waiting' && data.sentToDialog
        ? { status: 'sent_to_dialog' }
        : data;
    } catch {
      return { status: 'server_error' };
    }
  }, [fetch, nonce]);

  const verify = useCallback(async () => {
    const currentAttempt = ++attempt.current;
    const deadline = Date.now() + POLLING_TIMEOUT_MS;
    setIsPolling(true);

    while (Date.now() < deadline) {
      const data = await check();
      if (attempt.current !== currentAttempt) return;
      setStatus(data.status);
      if (data.status === 'ready' && data.chatId !== undefined) {
        setIsPolling(false);
        onComplete(String(data.chatId), nonce);
        return;
      }
      if (data.status === 'expired') {
        setIsPolling(false);
        return;
      }
      await timer(POLLING_INTERVAL_MS);
      if (attempt.current !== currentAttempt) return;
    }

    setIsPolling(false);
  }, [check, nonce, onComplete]);

  // A phone suspends the page while the person is in MAX: on return the check
  // starts anew instead of waiting for a request that may never finish.
  useEffect(() => {
    if (!destination || status === 'ready' || status === 'expired') {
      return;
    }
    const resume = () => {
      if (document.visibilityState === 'visible') {
        void verify();
      }
    };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [destination, status, verify]);

  const selectDestination = (value: MaxDestination) => {
    setDestination(value);
    void verify();
  };

  const copyCommand = useCallback(() => {
    copy(buildMaxConnectCommand(nonce));
    toaster.show(t('max_connection_copied', 'Command copied'), 'success');
  }, [nonce, t, toaster]);

  if (!destination) {
    return (
      <div className="flex flex-col gap-[12px] pt-[16px]">
        <div className="text-center font-semibold">
          {t('max_connection_choose_type', 'What do you want to connect?')}
        </div>
        <button
          type="button"
          onClick={() => selectDestination('group')}
          className="rounded-[8px] border border-tableBorder p-[14px] text-start"
        >
          <strong>{t('max_connection_group', 'Group')}</strong>
        </button>
        <button
          type="button"
          onClick={() => selectDestination('channel')}
          className="rounded-[8px] border border-tableBorder p-[14px] text-start"
        >
          <strong>{t('max_connection_channel', 'Channel')}</strong>
        </button>
      </div>
    );
  }

  const notice =
    status === 'bot_not_admin'
      ? t(
          'max_connection_bot_not_admin',
          'The bot is not an administrator yet. Make it an administrator in the settings of the group or channel.'
        )
      : status === 'missing_permissions'
      ? t(
          'max_connection_missing_permissions',
          'The bot does not have enough permissions. Allow it to read all messages and write messages.'
        )
      : status === 'sent_to_dialog'
      ? t(
          'max_connection_sent_to_dialog',
          'You sent the command to the bot. Publish it as a message in the group or channel itself.'
        )
      : status === 'expired'
      ? t(
          'max_connection_expired',
          'The code has expired. Close this window and add the channel again to get a new command.'
        )
      : status === 'max_error'
      ? isPolling
        ? t('max_connection_error', 'MAX is not responding. Trying again…')
        : t(
            'max_connection_error_stopped',
            'MAX is not responding. Check again later.'
          )
      : status === 'server_error'
      ? isPolling
        ? t(
            'max_connection_server_error',
            'Vezdepost is not responding. Trying again…'
          )
        : t(
            'max_connection_server_error_stopped',
            'Vezdepost is not responding. Check again later.'
          )
      : status === 'waiting' && !isPolling
      ? t(
          'max_connection_timed_out',
          'We have not found the command in MAX. Check that the bot is an administrator and can read all messages and write messages. Then publish the command in the group or channel itself again.'
        )
      : undefined;

  return (
    <div className="flex flex-col gap-[14px] pt-[12px] text-[14px]">
      <button
        type="button"
        onClick={() => {
          attempt.current += 1;
          setDestination(undefined);
          setIsPolling(false);
          setStatus('waiting');
        }}
        className="self-start text-textColor/70"
      >
        ← {t('max_connection_back', 'Back')}
      </button>

      <ol className="list-decimal space-y-[10px] ps-[20px]">
        <li>
          <a
            href={buildMaxBotUrl(maxBotName)}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            {t('max_connection_open_bot', 'Open the Vezdepost bot')}
          </a>{' '}
          (@{maxBotName.replace(/^@/, '')}).
        </li>
        <li>
          {destination === 'group'
            ? t(
                'max_connection_add_group',
                'Add the bot to the group and make it an administrator.'
              )
            : t(
                'max_connection_add_channel',
                'Add the bot to the channel and make it an administrator.'
              )}
        </li>
        <li>
          {t(
            'max_connection_admin_permissions',
            'Enable permission to read all messages and write messages.'
          )}
        </li>
        <li>
          {t(
            'max_connection_send_command',
            'Publish this command in the selected group or channel:'
          )}
        </li>
      </ol>

      <div className="flex items-center gap-[8px] rounded-[8px] border border-tableBorder p-[10px]">
        <code className="min-w-0 flex-1 break-all">
          {buildMaxConnectCommand(nonce)}
        </code>
        <Button type="button" onClick={copyCommand}>
          {t('max_connection_copy_command', 'Copy command')}
        </Button>
      </div>

      {isPolling ? (
        <div role="status" className="text-center text-textColor/70">
          <p>{t('max_connection_waiting', 'Waiting for MAX…')}</p>
          <p>
            {destination === 'group'
              ? t(
                  'max_connection_silent_group',
                  'The bot does not reply in the group. The result will appear here.'
                )
              : t(
                  'max_connection_silent_channel',
                  'The bot does not reply in the channel. The result will appear here.'
                )}
          </p>
        </div>
      ) : null}

      {notice ? (
        <div
          role="alert"
          // the dialog is as wide as its content: a long text must not stretch it
          className="w-0 min-w-full rounded-[8px] border border-tableBorder p-[12px]"
        >
          <p>{notice}</p>
          {!isPolling && status !== 'expired' ? (
            <Button
              type="button"
              className="mt-[10px]"
              onClick={() => void verify()}
            >
              {t('max_connection_check_again', 'Check again')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
