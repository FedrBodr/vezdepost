export const dynamic = 'force-dynamic';
import { ReactNode } from 'react';
import { Metadata, Viewport } from 'next';
import { MobileLayoutComponent } from '@gitroom/frontend/components/mobile/mobile.layout.component';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

// Chrome offers to translate a Russian page on an English phone
export const metadata: Metadata = { other: { google: 'notranslate' } };

export default function MobileLayout({ children }: { children: ReactNode }) {
  return <MobileLayoutComponent>{children}</MobileLayoutComponent>;
}
