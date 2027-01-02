import React, { type ReactNode } from 'react';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useChannelConnectAnalytics } from './channel-connect.analytics';

type ChannelSupportLinkProps = {
  platform?: string;
  source: 'channel_picker' | 'connection_error';
  className?: string;
  children: ReactNode;
};

export const ChannelSupportLink = ({
  platform,
  source,
  className,
  children,
}: ChannelSupportLinkProps) => {
  const t = useT();
  const contact = useVariables().supportUrl || 'mailto:fedrbodr@gmail.com';
  const isEmail = /^mailto:/i.test(contact);
  const { requestClicked } = useChannelConnectAnalytics();
  const analyticsPlatform = platform ?? 'unspecified';
  const displayPlatform = platform === 'x' ? 'X' : platform;
  const subject = platform
    ? t('provider_connection_help_email_subject', {
        defaultValue: "Can't connect {{platform}} in Vezdepost",
        platform: displayPlatform,
      })
    : t(
        'request_new_platform_email_subject',
        'Request a new platform in Vezdepost'
      );

  return (
    <a
      className={className}
      href={
        isEmail
          ? `${contact}${
              contact.includes('?') ? '&' : '?'
            }subject=${encodeURIComponent(subject)}`
          : contact
      }
      {...(!isEmail && { target: '_blank', rel: 'noopener noreferrer' })}
      onClick={() => {
        try {
          requestClicked(analyticsPlatform, source);
        } catch {
          // Analytics must never interfere with opening the user's mail client.
        }
      }}
    >
      {children}
    </a>
  );
};
