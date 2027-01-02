import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@gitroom/orchestrator/signals/email.signal';

const activities = vi.hoisted(() => ({
  getUserOrgs: vi.fn(),
  sendDigestEmail: vi.fn(),
}));
const sleep = vi.hoisted(() => vi.fn());
const continueAsNew = vi.hoisted(() => vi.fn());
const signal = vi.hoisted(() => ({ send: (_items: unknown[]): void => {} }));

vi.mock('@temporalio/workflow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@temporalio/workflow')>()),
  proxyActivities: () => activities,
  setHandler: (_signal: unknown, handler: (items: unknown[]) => void) => {
    signal.send = handler;
  },
  condition: async (ready: () => boolean) => {
    if (!ready()) {
      throw new Error('the workflow waits for a signal');
    }
  },
  sleep,
  continueAsNew,
}));

import * as workflows from './index';

const first: Email = { title: 'First', message: 'One', type: 'success' };
const second: Email = { title: 'Second', message: 'Two', type: 'fail' };

beforeEach(() => {
  for (const mock of [...Object.values(activities), sleep, continueAsNew]) {
    mock.mockReset();
  }
  activities.getUserOrgs.mockResolvedValue({
    users: [{ user: { id: 'user-1' } }, { user: { id: 'user-2' } }],
  });
});

const run = () =>
  workflows.digestEmailWorkflowVezdepostV1({
    organizationId: 'org-1',
    queue: [first],
  });

describe('digestEmailWorkflowVezdepostV1', () => {
  it('collects for an hour, then sends one digest to each member', async () => {
    sleep.mockImplementation(async () => signal.send([second]));
    await run();

    expect(sleep.mock.calls).toEqual([[3600000]]);
    expect(activities.sendDigestEmail.mock.calls).toEqual(
      ['user-1', 'user-2'].map((userId) => [
        { organizationId: 'org-1', userId, items: [first, second] },
      ])
    );
    expect(continueAsNew.mock.calls).toEqual([
      [{ organizationId: 'org-1', queue: [] }],
    ]);
  });

  it('keeps what arrives during sending for the next digest', async () => {
    activities.sendDigestEmail.mockImplementationOnce(async () =>
      signal.send([second])
    );
    await run();

    for (const [digest] of activities.sendDigestEmail.mock.calls) {
      expect(digest.items).toEqual([first]);
    }
    expect(continueAsNew.mock.calls).toEqual([
      [{ organizationId: 'org-1', queue: [second] }],
    ]);
  });

  it('leaves the old workflow in place for the digests it has started', () => {
    expect(workflows.digestEmailWorkflow).toBeTypeOf('function');
  });
});
