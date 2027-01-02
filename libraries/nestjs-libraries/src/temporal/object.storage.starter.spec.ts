import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ObjectStorageStarter } from './object.storage.starter';

const createStarter = (start = vi.fn().mockResolvedValue(undefined)) => ({
  starter: new ObjectStorageStarter({
    client: { getRawClient: () => ({ workflow: { start } }) },
  } as any),
  start,
});

const VARIABLES = {
  OBJECT_STORAGE_ENDPOINT: 'https://storage.example.test',
  OBJECT_STORAGE_REGION: 'region',
  OBJECT_STORAGE_BUCKET: 'bucket',
  OBJECT_STORAGE_ACCESS_KEY: 'access',
  OBJECT_STORAGE_SECRET_KEY: 'secret',
};
const set = (variables: Record<string, string>) =>
  Object.entries(variables).forEach(([name, value]) => vi.stubEnv(name, value));

describe('ObjectStorageStarter', () => {
  beforeEach(() => {
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('RUN_CRON', '');
    set(VARIABLES);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('starts one process for the installation, without RUN_CRON', async () => {
    const { starter, start } = createStarter();
    await starter.onApplicationBootstrap();
    expect(start).toHaveBeenCalledWith('objectStorageWorkflowV1', {
      workflowId: 'object-storage',
      taskQueue: 'main',
      // a second start joins the process that is already running
      workflowIdConflictPolicy: 'USE_EXISTING',
    });
  });

  it.each([
    [
      'no variables',
      Object.fromEntries(Object.keys(VARIABLES).map((name) => [name, ''])),
    ],
    ['a part of them', { OBJECT_STORAGE_BUCKET: '' }],
    ['the files in Cloudflare', { STORAGE_PROVIDER: 'cloudflare' }],
  ])('starts nothing with %s', async (_name, variables) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    set(variables);
    const { starter, start } = createStarter();
    await starter.onApplicationBootstrap();
    expect(start).not.toHaveBeenCalled();
  });

  it('tries again when Temporal is not up yet, and does not hold the start', async () => {
    vi.useFakeTimers();
    const start = vi
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue(undefined);
    const { starter } = createStarter(start);
    const error = vi
      .spyOn((starter as any)._logger, 'error')
      .mockReturnValue(undefined);
    await starter.onApplicationBootstrap();
    expect(start).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(start).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(start).toHaveBeenCalledTimes(3);
    expect(error).not.toHaveBeenCalled();
  });

  it('gives up after a while and says so, also without a client', async () => {
    vi.useFakeTimers();
    const starter = new ObjectStorageStarter({ client: undefined } as any);
    const error = vi
      .spyOn((starter as any)._logger, 'error')
      .mockReturnValue(undefined);
    await starter.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(error).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
