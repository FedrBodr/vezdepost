'use client';

import { useCallback } from 'react';
import useSWR from 'swr';
import useCookie, { setCookie } from 'react-use-cookie';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useVariables } from '@gitroom/react/helpers/variable.context';

export interface TeamInviteInfo {
  id: string;
  state: 'open' | 'other_email' | 'member';
  organization: string;
  role: 'USER' | 'ADMIN';
  invitedBy: string | null;
}

/** The invite a link left in this browser, until the person answers it. */
export const useTeamInvite = () => {
  const fetch = useFetch();
  const { isSecured } = useVariables();
  const [org] = useCookie('org');
  // without https the cookies do not reach the server
  const headers: Record<string, string> = !isSecured && org ? { org } : {};

  const forget = useCallback(() => {
    if (!isSecured) {
      setCookie('org', '', { days: -1 });
    }
  }, [isSecured]);

  const load = useCallback(
    async (path: string): Promise<TeamInviteInfo | null> => {
      const response = await fetch(path, { headers });
      if (!response.ok) {
        throw new Error('Could not load the invite');
      }
      const { invite } = await response.json();
      // the server forgets these too
      if (!invite || invite.state === 'member') {
        forget();
      }
      return invite;
    },
    [fetch, org, isSecured, forget]
  );
  const { data, isLoading, mutate } = useSWR('/user/invite', load, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    revalidateIfStale: false,
    refreshWhenOffline: false,
    refreshWhenHidden: false,
    shouldRetryOnError: false,
  });

  const send = useCallback(
    async (path: string, method: string, body: object) => {
      const response = await fetch(path, {
        method,
        headers,
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        throw new Error('Could not answer the invite');
      }
      return response.json();
    },
    [fetch, org, isSecured]
  );
  return {
    invite: data,
    waiting: isLoading || !!data,
    reload: useCallback(() => mutate(), [mutate]),
    hide: useCallback(() => mutate(null, { revalidate: false }), [mutate]),
    join: useCallback(
      async (id: string, keepCurrent: boolean) => {
        const { state } = await send('/user/join-org', 'POST', {
          id,
          keepCurrent,
        });
        if (state !== 'other_email' && state !== 'changed') {
          forget();
        }
        return state as TeamInviteInfo['state'] | 'joined' | 'changed' | null;
      },
      [send, forget]
    ),
    decline: useCallback(async () => {
      await send('/user/invite', 'DELETE', {});
      forget();
    }, [send, forget]),
  };
};
