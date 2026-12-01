import { beforeEach, describe, expect, it, vi } from 'vitest';

const lookupActivities = vi.hoisted(() => ({ getIntegrationsById: vi.fn() }));
const refreshActivities = vi.hoisted(() => ({
  scheduledRefreshToken: vi.fn(),
}));
const proxyOptions = vi.hoisted(() => [] as Array<Record<string, any>>);
const sleep = vi.hoisted(() => vi.fn());
const continueAsNew = vi.hoisted(() => vi.fn());
const info = vi.hoisted(() => ({ continueAsNewSuggested: false }));

vi.mock('@temporalio/workflow', async (importOriginal) => {
  const temporal = await importOriginal<
    typeof import('@temporalio/workflow')
  >();

  return {
    ...temporal,
    proxyActivities: vi.fn((options: Record<string, any>) => {
      proxyOptions.push(options);
      return options.retry?.initialInterval === '1 minute'
        ? refreshActivities
        : lookupActivities;
    }),
    sleep,
    continueAsNew,
    workflowInfo: () => info,
  };
});

import { refreshTokenWorkflowV2 } from './refresh.token.workflow.v2';

const MINUTE = 60 * 1000;
const args = { organizationId: 'org-1', integrationId: 'int-1' };
type IntegrationFixture = {
  id: string;
  deletedAt: Date | null;
  inBetweenSteps: boolean;
  refreshNeeded: boolean;
  tokenExpiration: Date;
};
const active = (expiresInMs: number): IntegrationFixture => ({
  id: 'int-1',
  deletedAt: null,
  inBetweenSteps: false,
  refreshNeeded: false,
  tokenExpiration: new Date(Date.now() + expiresInMs),
});
const disconnected = { ...active(0), refreshNeeded: true };

describe('refreshTokenWorkflowV2', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T15:00:00.000Z'));
    lookupActivities.getIntegrationsById.mockReset();
    refreshActivities.scheduledRefreshToken.mockReset();
    sleep.mockReset();
    continueAsNew.mockReset();
    info.continueAsNewSuggested = false;
    sleep.mockImplementation(async (milliseconds: number) => {
      vi.setSystemTime(new Date(Date.now() + milliseconds));
    });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  it('runs the scheduled refresh activity, not the post refresh, with Temporal retries', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(active(1 * MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken.mockResolvedValue({});

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe(false);

    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
    const refreshProxy = proxyOptions.find(
      (options) => options.retry?.initialInterval === '1 minute'
    );
    expect(refreshProxy?.retry.maximumAttempts).toBeGreaterThan(1);
  });

  it('refreshes up to five minutes before the token expiration, never after it', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(disconnected);

    await refreshTokenWorkflowV2(args);

    // Math.random 0.5 of a 5 minute window
    expect(sleep).toHaveBeenCalledWith(50 * MINUTE - 2.5 * MINUTE);
  });

  it('keeps the jitter within half of a short remaining time', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(4 * MINUTE))
      .mockResolvedValueOnce(disconnected);

    await refreshTokenWorkflowV2(args);

    const slept = sleep.mock.calls[0][0] as number;
    expect(slept).toBeGreaterThanOrEqual(2 * MINUTE);
    expect(slept).toBeLessThanOrEqual(4 * MINUTE);
  });

  it('keeps the channel and tries again later when the refresh keeps failing transiently', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(active(1 * MINUTE))
      .mockResolvedValueOnce(active(-14 * MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken
      .mockRejectedValueOnce(new Error('VK ID refresh failed after retries'))
      .mockResolvedValueOnce({});

    await refreshTokenWorkflowV2(args);

    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(2, 15 * MINUTE);
    // the retry uses the integration read after the pause
    expect(
      refreshActivities.scheduledRefreshToken.mock.calls[1][0].tokenExpiration
    ).toEqual(new Date('2026-12-01T14:46:00.000Z'));
  });

  it('stops retrying once the channel was disconnected in the meantime', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(active(1 * MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken.mockRejectedValue(
      new Error('VK ID refresh failed after retries')
    );

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe(false);
    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => IntegrationFixture | null]>([
    ['deleted', () => ({ ...active(MINUTE), deletedAt: new Date() })],
    ['between steps', () => ({ ...active(MINUTE), inBetweenSteps: true })],
    ['disconnected', () => disconnected],
    ['missing', () => null],
    ['already expired', () => active(-MINUTE)],
  ])('ends without refreshing a %s channel', async (_name, integration) => {
    lookupActivities.getIntegrationsById.mockResolvedValueOnce(integration());

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe(false);
    expect(refreshActivities.scheduledRefreshToken).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('continues as new when Temporal suggests it, to keep the history small', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(active(1 * MINUTE));
    refreshActivities.scheduledRefreshToken.mockImplementation(async () => {
      info.continueAsNewSuggested = true;
      return {};
    });
    continueAsNew.mockResolvedValue('continued');

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe('continued');
    expect(continueAsNew).toHaveBeenCalledWith(args);
  });
});
