'use client';

import { useVariables } from '@gitroom/react/helpers/variable.context';
import { Analytics as DubAnalyticsIn } from '@dub/analytics/react';
import { getCookie } from 'react-use-cookie';
import { FC } from 'react';

export const DubAnalytics: FC<{ referDomain?: string }> = ({ referDomain }) => {
  if (!referDomain) return null;
  return (
    <DubAnalyticsIn
      domainsConfig={{
        refer: referDomain,
      }}
    />
  );
};

export const useDubClickId = () => {
  const { dub } = useVariables();
  if (!dub) return undefined;

  const dubCookie = getCookie('dub_partner_data', '{}');
  return JSON.parse(dubCookie)?.clickId || undefined;
};
