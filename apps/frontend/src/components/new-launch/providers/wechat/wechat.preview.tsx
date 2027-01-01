'use client';

import React, { FC } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { GeneralPreviewComponent } from '@gitroom/frontend/components/launches/general.preview.component';
import { useIntegration } from '@gitroom/frontend/components/launches/helpers/use.integration';
import { useMediaDirectory } from '@gitroom/react/helpers/use.media.directory';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

export const WechatPreview: FC<{
  maximumCharacters?: number;
}> = (props) => {
  const { value } = useIntegration();
  const mediaDir = useMediaDirectory();
  const t = useT();
  const control = useFormContext()?.control;
  const [title, author, digest, mainImage] = useWatch({
    control,
    name: ['title', 'author', 'digest', 'main_image'],
  });
  const cover = mainImage?.path || value?.[0]?.image?.[0]?.path;

  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-[8px] p-[15px] pb-0">
        {!!cover && (
          <img
            src={mediaDir.set(cover)}
            alt={t('label_cover_picture', 'Cover picture')}
            className="w-full aspect-[2.35/1] object-cover rounded-[8px]"
          />
        )}
        <div className="text-[22px] font-[600] break-words">
          {title || t('label_title', 'Title')}
        </div>
        {!!author && <div className="text-[14px] opacity-60">{author}</div>}
        {!!digest && (
          <div className="text-[14px] opacity-60 break-words">{digest}</div>
        )}
      </div>
      <GeneralPreviewComponent maximumCharacters={props.maximumCharacters} />
    </div>
  );
};
