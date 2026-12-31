import { NextRequest, NextResponse } from 'next/server';
import { internalFetch } from '@gitroom/helpers/utils/internal.fetch';
import { isQuickTime } from '@gitroom/frontend/components/mobile/image.compression';
import { handleShare } from '@gitroom/frontend/components/mobile/share.handler';

export const dynamic = 'force-dynamic';

const upload = async (file: File) => {
  // The redirect cannot wait for a conversion; the «+» button on /m can
  if (isQuickTime(file)) {
    return null;
  }
  const formData = new FormData();
  formData.append('file', file, file.name);
  const response = await internalFetch('/media/upload-simple', {
    method: 'POST',
    body: formData,
  });
  if (!response.ok) {
    return null;
  }
  const data = await response.json();
  return typeof data?.id === 'string' && typeof data?.path === 'string'
    ? { id: data.id, path: data.path }
    : null;
};

/**
 * Behind Caddy request.nextUrl holds the internal address (http, port 5000).
 * The proxy's redirects reach the browser as a bare path because Next strips
 * the origin there; it does not do so for route handlers.
 */
const redirectTo = (path: string, status: 303 | 307) =>
  new NextResponse(null, { status, headers: { Location: path } });

/**
 * Android Web Share Target: files and text arrive here as multipart/form-data.
 * The path is excluded from the proxy matcher (its body clone is capped at
 * 10 MB), so the auth check happens here.
 */
export async function POST(request: NextRequest) {
  if (!request.cookies.get('auth') && !request.headers.get('auth')) {
    return redirectTo('/auth/login', 303);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return redirectTo('/m?share_error=1', 303);
  }
  const target = await handleShare(form, { upload });
  return redirectTo(target, 303);
}

/** A plain GET (someone typing the URL) just opens the editor. */
export function GET() {
  return redirectTo('/m', 307);
}
