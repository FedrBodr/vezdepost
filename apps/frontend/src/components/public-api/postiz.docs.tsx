'use client';

import React, { FC } from 'react';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

// The documentation of upstream until we have our own: change it only here
const docsUrl = 'https://docs.postiz.com';
const pages = {
  api: '/public-api/introduction',
  oauth: '/public-api/oauth',
  mcp: '/mcp/introduction',
} as const;

type DocsPage = keyof typeof pages;

export const PostizDocsLink: FC<{ page: DocsPage }> = ({ page }) => {
  const t = useT();
  return (
    <a
      className="cursor-pointer px-[16px] h-[36px] bg-[#612BD3] hover:bg-[#5520CB] text-white transition-colors rounded-[8px] text-[13px] font-[600] flex items-center gap-[6px] shrink-0"
      href={docsUrl + pages[page]}
      target="_blank"
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6" /><polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" /></svg>
      {t('postiz_documentation', 'Postiz documentation')}
    </a>
  );
};

/** The examples there carry the addresses of Postiz, a copied one leaks the key */
export const PostizDocsNote: FC<{ page: DocsPage }> = ({ page }) => {
  const t = useT();
  const { backendUrl, frontEndUrl, mcpUrl } = useVariables();
  const api = ['https://api.postiz.com', backendUrl];
  const addresses = {
    api: [api],
    oauth: [api, ['https://platform.postiz.com', frontEndUrl]],
    mcp: [['https://mcp.postiz.com', mcpUrl || backendUrl]],
  }[page];

  return (
    <div className="text-[13px] text-customColor18 leading-[1.6]">
      {t(
        'postiz_documentation_note',
        'Vezdepost is a fork of Postiz and has no documentation of its own yet. Ads and automations from the Postiz documentation do not work here, and MAX and VK communities are not described there.'
      )}{' '}
      {t(
        'postiz_documentation_addresses',
        'Replace the addresses in its examples, otherwise your key goes to the Postiz server:'
      )}
      <ul>
        {addresses.map(([theirs, ours]) => (
          <li key={theirs} className="break-all">
            {theirs} → {ours}
          </li>
        ))}
      </ul>
    </div>
  );
};
