'use client';

import React, { FC, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@gitroom/react/form/button';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import {
  TeamInviteInfo,
  useTeamInvite,
} from '@gitroom/frontend/components/layout/use.team.invite';

const Row: FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex gap-[12px] mobile:flex-col mobile:gap-[2px]">
    <div className="w-[110px] shrink-0 text-textItemBlur">{label}</div>
    <div className="flex-1 min-w-0 truncate font-[600]" title={value}>
      {value}
    </div>
  </div>
);

export const TeamInviteModal: FC<{
  initial: TeamInviteInfo;
  phone: boolean;
  close: () => void;
  onGone: () => void;
}> = ({ initial, phone, close, onGone }) => {
  const t = useT();
  const user = useUser();
  const { join, decline, reload } = useTeamInvite();
  const [invite, setInvite] = useState(initial);
  const [state, setState] = useState<
    TeamInviteInfo['state'] | 'joined' | 'invalid'
  >(initial.state);
  const [error, setError] = useState('');
  const [sending, setSending] = useState<'join' | 'decline' | null>(null);
  const sent = useRef(false);
  // also when another window closes them all
  useEffect(() => onGone, []);

  const answer = useCallback(
    (kind: 'join' | 'decline', send: () => Promise<void>) => async () => {
      if (sent.current) {
        return;
      }
      sent.current = true;
      setSending(kind);
      setError('');
      try {
        await send();
      } catch {
        setError(
          t(
            'team_invite_failed',
            'Your answer could not be sent. Please try again.'
          )
        );
      }
      sent.current = false;
      setSending(null);
    },
    [t]
  );

  const accept = answer('join', async () => {
    const result = await join(invite.id, phone);
    if (result === 'changed') {
      const next = await reload();
      if (next) {
        setInvite(next);
        setState(next.state);
        setError(
          t(
            'team_invite_changed',
            'You have opened another invite. Please check it and answer again.'
          )
        );
        return;
      }
    }
    if (result === 'joined' && !phone) {
      window.location.reload();
      return;
    }
    setState(!result || result === 'changed' ? 'invalid' : result);
  });

  const refuse = answer('decline', async () => {
    await decline();
    close();
  });

  const text = {
    open: t(
      'team_invite_explain',
      'Members of the team will see the channels and posts you add there, and its admins will be able to manage them. The admins will also see your email.'
    ),
    other_email: t(
      'team_invite_other_email',
      'This invite was sent to another address, and you are signed in as {{email}}. Sign in with that address or ask for a link that is not sent by email.',
      { email: user?.email }
    ),
    member: t('team_invite_member', 'You are already in this team.'),
    joined: t(
      'team_invite_joined',
      'You have joined the team. It opens in the desktop version.'
    ),
    invalid: t(
      'team_invite_invalid',
      'This invite is no longer valid. Please ask for a new one.'
    ),
  }[state];

  return (
    <div className="flex flex-col gap-[20px] text-[14px]">
      <div className="flex flex-col gap-[12px] rounded-[12px] border border-newBorder p-[16px]">
        <Row
          label={t('team_invite_team', 'Team')}
          value={invite.organization}
        />
        {!!invite.invitedBy && (
          <Row
            label={t('team_invite_from', 'Invited by')}
            value={invite.invitedBy}
          />
        )}
        <Row
          label={t('team_invite_role', 'Your role')}
          value={
            invite.role === 'ADMIN' ? t('admin', 'Admin') : t('user', 'User')
          }
        />
      </div>
      <div className="break-words" aria-live="polite">
        {text}
      </div>
      {state === 'open' && phone && (
        <div>
          {t(
            'team_invite_phone',
            'The team opens in the desktop version: here you stay in your current one.'
          )}
        </div>
      )}
      {!!error && (
        <div role="alert" className="text-red-500">
          {error}
        </div>
      )}
      <div className="flex gap-[12px] mobile:flex-col">
        {state === 'open' && (
          <Button
            className="rounded-[8px] mobile:min-h-[44px]"
            loading={sending === 'join'}
            disabled={!!sending}
            onClick={accept}
          >
            {t('team_invite_accept', 'Join')}
          </Button>
        )}
        {state !== 'open' && (
          <Button
            className="rounded-[8px] mobile:min-h-[44px]"
            disabled={!!sending}
            onClick={close}
          >
            {t('team_invite_ok', 'OK')}
          </Button>
        )}
        {(state === 'open' || state === 'other_email') && (
          <Button
            secondary={true}
            className="rounded-[8px] mobile:min-h-[44px]"
            loading={sending === 'decline'}
            disabled={!!sending}
            onClick={refuse}
          >
            {t('team_invite_decline', 'Decline')}
          </Button>
        )}
      </div>
    </div>
  );
};

/** Shows the invite a link brought; only the button in the window joins. */
export const TeamInvite: FC<{ phone?: boolean }> = ({ phone }) => {
  const t = useT();
  const modals = useModals();
  const { invite, hide } = useTeamInvite();
  const opened = useRef(false);
  const [gone, setGone] = useState(0);

  // through the state: nothing to do when the whole page goes away
  useEffect(() => {
    if (gone) {
      opened.current = false;
      hide();
    }
  }, [gone]);

  useEffect(() => {
    if (!invite || opened.current) {
      return;
    }
    opened.current = true;
    modals.openModal({
      id: 'team-invite',
      title: t('team_invite_title', 'Invite to a team'),
      closeButtonAriaLabel: t('close', 'Close'),
      size: 520,
      children: (close) => (
        <TeamInviteModal
          initial={invite}
          phone={!!phone}
          close={close}
          onGone={() => setGone((times) => times + 1)}
        />
      ),
    });
  }, [invite]);

  return null;
};
