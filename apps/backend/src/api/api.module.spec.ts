import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const ask = async (env: Record<string, string>) => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(__dirname, 'api.module.boot.cjs')],
    {
      env: {
        PATH: process.env.PATH,
        STORAGE_PROVIDER: 'local',
        UPLOAD_DIRECTORY: '/tmp',
        DISABLE_SSRF_PROTECTION: 'true',
        ...env,
      },
    }
  );
  return JSON.parse(/^ANSWER (.*)$/m.exec(stdout)![1]);
};

// Everything that Nest puts together itself: the controller is registered, its
// service is found, and there is no sign-in in front of it
describe('ApiModule', () => {
  it('serves the links of the uploads', { timeout: 120_000 }, async () => {
    const [without, unreachable] = await Promise.all([
      ask({}),
      ask({
        OBJECT_STORAGE_ENDPOINT: 'http://127.0.0.1:1',
        OBJECT_STORAGE_REGION: 'region',
        OBJECT_STORAGE_BUCKET: 'bucket',
        OBJECT_STORAGE_ACCESS_KEY: 'access',
        OBJECT_STORAGE_SECRET_KEY: 'secret',
      }),
    ]);
    expect(without).toEqual({ status: 404, retryAfter: null, policy: true });
    expect(unreachable).toEqual({
      status: 503,
      retryAfter: '30',
      policy: true,
    });
  });
});
