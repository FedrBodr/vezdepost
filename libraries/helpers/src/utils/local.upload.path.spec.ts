import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isStoredUploadUrl } from './local.upload.path';

beforeEach(() => {
  vi.stubEnv('FRONTEND_URL', 'https://app.example.com');
  vi.stubEnv('STORAGE_PROVIDER', 'local');
  vi.stubEnv('UPLOAD_PREVIOUS_URLS', '');
  vi.stubEnv('CLOUDFLARE_BUCKET_URL', 'https://files.example.net/');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('isStoredUploadUrl', () => {
  it.each([
    'https://app.example.com/uploads/2026/12/01/a.png',
    'http://app.example.com/uploads/2026/12/01/a.png',
    'https://app.example.com:443/uploads/a.png?v=1#x',
    'https://APP.example.com/uploads/my%20picture.png',
  ])('accepts a file of the uploads: %s', (url) => {
    expect(isStoredUploadUrl(url)).toBe(true);
  });

  it.each([
    'https://other.example/uploads/a.png',
    'https://app.example.com.other.example/uploads/a.png',
    'https://app.example.com@other.example/uploads/a.png',
    'https://user:pass@app.example.com/uploads/a.png',
    'https://app.example.com:8443/uploads/a.png',
    'https://app.example.com/a.png',
    'https://app.example.com/uploads/',
    'https://app.example.com/uploads/../api/a.png',
    'https://app.example.com/uploads/..%2Fapi/a.png',
    'https://app.example.com/uploads/%2e%2e%5capi/a.png',
    'https://app.example.com/uploads/%zz.png',
    '//app.example.com/uploads/a.png',
    '/uploads/a.png',
    'data:image/png;base64,AAAA',
    'ftp://app.example.com/uploads/a.png',
    '',
  ])('refuses anything else: %s', (url) => {
    expect(isStoredUploadUrl(url)).toBe(false);
  });

  it('accepts the previous addresses of the site', () => {
    const url = 'http://192.0.2.1:4007/uploads/2026/07/09/a.png';
    expect(isStoredUploadUrl(url)).toBe(false);

    vi.stubEnv(
      'UPLOAD_PREVIOUS_URLS',
      'https://old.example.com/, http://192.0.2.1:4007'
    );
    expect(isStoredUploadUrl(url)).toBe(true);
    expect(isStoredUploadUrl('https://old.example.com/uploads/a.png')).toBe(
      true
    );
    expect(isStoredUploadUrl('http://192.0.2.1/uploads/a.png')).toBe(false);
  });

  it('skips a previous address that is not an address', () => {
    vi.stubEnv('UPLOAD_PREVIOUS_URLS', 'not an address,https://old.example.com');
    expect(isStoredUploadUrl('https://old.example.com/uploads/a.png')).toBe(
      true
    );
  });

  it('accepts the bucket only when it is the storage', () => {
    const url = 'https://files.example.net/abc.png';
    expect(isStoredUploadUrl(url)).toBe(false);

    vi.stubEnv('STORAGE_PROVIDER', 'cloudflare');
    expect(isStoredUploadUrl(url)).toBe(true);
    // uploaded before the storage was changed
    expect(isStoredUploadUrl('https://app.example.com/uploads/a.png')).toBe(
      true
    );

    vi.stubEnv('CLOUDFLARE_BUCKET_URL', 'https://files.example.net/team');
    expect(isStoredUploadUrl('https://files.example.net/team/a.png')).toBe(true);
    expect(isStoredUploadUrl('https://files.example.net/teams/a.png')).toBe(
      false
    );
  });

  it('accepts nothing without an address of the site', () => {
    vi.stubEnv('FRONTEND_URL', '');
    expect(isStoredUploadUrl('https://app.example.com/uploads/a.png')).toBe(
      false
    );
  });
});
