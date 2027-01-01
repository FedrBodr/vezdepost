'use client';

import { FC } from 'react';
import {
  PostComment,
  withProvider,
} from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import { Input } from '@gitroom/react/form/input';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { MediaComponent } from '@gitroom/frontend/components/media/media.component';
import { WechatDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/wechat.dto';
import { WechatPreview } from '@gitroom/frontend/components/new-launch/providers/wechat/wechat.preview';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

const WechatSettings: FC = () => {
  const form = useSettings();
  const t = useT();
  return (
    <>
      <Input
        label="Article title (up to 32 characters)"
        translationKey="label_wechat_title"
        {...form.register('title')}
      />
      <Input
        label="Author (up to 16 characters)"
        translationKey="label_wechat_author"
        {...form.register('author')}
      />
      <Input
        label="Short description (up to 120 characters)"
        translationKey="label_wechat_digest"
        {...form.register('digest')}
      />
      <MediaComponent
        label={t('label_cover_picture', 'Cover picture')}
        description={t(
          'wechat_cover_description',
          'Without a cover the first attached picture is used'
        )}
        {...form.register('main_image')}
      />
    </>
  );
};

export default withProvider({
  postComment: PostComment.POST,
  minimumCharacters: [],
  SettingsComponent: WechatSettings,
  CustomPreviewComponent: WechatPreview,
  dto: WechatDto,
  maximumCharacters: 19999,
  inlineImages: true,
});
