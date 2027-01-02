import { beforeEach, describe, expect, it, vi } from 'vitest';

const { transferUploads, sleep, continueAsNew, proxyOptions, info } =
  vi.hoisted(() => ({
    transferUploads: vi.fn(),
    sleep: vi.fn(),
    continueAsNew: vi.fn(),
    proxyOptions: [] as any[],
    info: { continueAsNewSuggested: false },
  }));

vi.mock('@temporalio/workflow', () => ({
  proxyActivities: (options: any) => {
    proxyOptions.push(options);
    return { transferUploads };
  },
  sleep,
  workflowInfo: () => info,
  continueAsNew: (...args: any[]) => {
    continueAsNew(...args);
    return 'continued';
  },
}));

import { objectStorageWorkflowV1 } from './object.storage.workflow.v1';

describe('objectStorageWorkflowV1', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    info.continueAsNewSuggested = false;
    transferUploads.mockReset().mockResolvedValue({ more: false });
  });

  const passes = (count: number) =>
    transferUploads.mockImplementation(async () => {
      if (transferUploads.mock.calls.length >= count) {
        info.continueAsNewSuggested = true;
      }
      return { more: false };
    });

  it('makes a pass every five minutes', async () => {
    passes(3);
    await objectStorageWorkflowV1();
    expect(transferUploads).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([
      ['5 minutes'],
      ['5 minutes'],
      ['5 minutes'],
    ]);
  });

  it('does not wait while there is more to do', async () => {
    passes(3);
    transferUploads.mockResolvedValueOnce({ more: true });
    await objectStorageWorkflowV1();
    expect(transferUploads).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('lives through a failed pass', async () => {
    passes(3);
    transferUploads.mockRejectedValueOnce(new Error('the worker is gone'));
    await objectStorageWorkflowV1();
    expect(transferUploads).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it('closes its history after a while', async () => {
    await expect(objectStorageWorkflowV1()).resolves.toBe('continued');
    expect(transferUploads).toHaveBeenCalledTimes(200);
    expect(continueAsNew).toHaveBeenCalledTimes(1);
  });

  it('notices a dead worker by the heartbeat and never retries on top', () => {
    expect(proxyOptions).toEqual([
      {
        startToCloseTimeout: '2 hours',
        heartbeatTimeout: '3 minutes',
        retry: { maximumAttempts: 1 },
      },
    ]);
  });
});
