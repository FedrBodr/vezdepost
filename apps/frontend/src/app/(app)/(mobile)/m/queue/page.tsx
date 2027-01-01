export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { getT } from '@gitroom/react/translation/get.translation.service.backend';
import { MobileQueueScreen } from '@gitroom/frontend/components/mobile/mobile.queue.screen';

export const generateMetadata = async (): Promise<Metadata> => {
  const t = await getT();
  return {
    title: t('mobile_queue_page_title', 'Vezdepost — queue'),
    description: '',
  };
};

export default function MobileQueuePage() {
  return <MobileQueueScreen />;
}
