export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { getT } from '@gitroom/react/translation/get.translation.service.backend';
import { MobileChannelsScreen } from '@gitroom/frontend/components/mobile/mobile.channels.screen';

export const generateMetadata = async (): Promise<Metadata> => {
  const t = await getT();
  return {
    title: t('mobile_channels_page_title', 'Vezdepost — channels'),
    description: '',
  };
};

export default function MobileChannelsPage() {
  return <MobileChannelsScreen />;
}
