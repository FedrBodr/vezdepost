'use client';

import React, { FC } from 'react';
import clsx from 'clsx';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

export const SourceCodeLink: FC<{ className?: string }> = ({ className }) => {
  const t = useT();
  const { sourceCodeUrl } = useVariables();

  if (!sourceCodeUrl) {
    return null;
  }

  return (
    <a
      href={sourceCodeUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={clsx('text-[12px] leading-[18px] underline', className)}
    >
      {t('source_code', 'Source code')}
    </a>
  );
};
