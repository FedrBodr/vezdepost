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
const T0 = new Date('2026-12-01T15:00:00.000Z').getTime();
const args = { organizationId: 'org-1', integrationId: 'int-1' };
// tokenExpiration is absolute: T0 + the given offset
const active = (expiresAtFromT0: number) => ({
  id: 'int-1',
  deletedAt: null as Date | null,
  inBetweenSteps: false,
  refreshNeeded: false,
  tokenExpiration: new Date(T0 + expiresAtFromT0),
});
const disconnected = { ...active(0), refreshNeeded: true };

describe('refreshTokenWorkflowV2', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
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
      .mockResolvedValueOnce(active(50 * MINUTE))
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

  it('sleeps until the new expiration when a post refreshed the token while it slept', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      // a post refreshed meanwhile: the stored token now expires much later
      .mockResolvedValueOnce(active(110 * MINUTE))
      .mockResolvedValueOnce(active(110 * MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken.mockResolvedValue({});

    await refreshTokenWorkflowV2(args);

    expect(sleep).toHaveBeenNthCalledWith(1, 47.5 * MINUTE);
    // planned again from the new expiration, nothing refreshed early
    expect(sleep).toHaveBeenNthCalledWith(2, 60 * MINUTE);
    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
    expect(Date.now()).toBe(T0 + 107.5 * MINUTE);
  });

  it('does not refresh in a loop when the stored expiration did not move', async () => {
    lookupActivities.getIntegrationsById.mockResolvedValue(active(50 * MINUTE));
    refreshActivities.scheduledRefreshToken.mockResolvedValue({});

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe(false);

    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenNthCalledWith(2, 2.5 * MINUTE);
  });

  it('keeps the channel and tries again later when the refresh keeps failing transiently', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(active(50 * MINUTE))
      // the access token expired during the pause: still retried
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken
      .mockRejectedValueOnce(new Error('VK ID refresh failed after retries'))
      .mockResolvedValueOnce({});

    await refreshTokenWorkflowV2(args);

    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(2, 15 * MINUTE);
    expect(Date.now()).toBeGreaterThan(T0 + 50 * MINUTE);
  });

  it('stops retrying once another refresh stored a new pair', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(active(120 * MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken.mockRejectedValueOnce(
      new Error('VK ID refresh failed after retries')
    );

    await refreshTokenWorkflowV2(args);

    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
    // failed at 47.5, paused until 62.5, then planned for 120 - 2.5
    expect(sleep).toHaveBeenLastCalledWith(55 * MINUTE);
  });

  it('stops retrying once the channel was disconnected in the meantime', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken.mockRejectedValue(
      new Error('VK ID refresh failed after retries')
    );

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe(false);
    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['deleted', () => ({ ...active(MINUTE), deletedAt: new Date() })],
    ['between steps', () => ({ ...active(MINUTE), inBetweenSteps: true })],
    ['disconnected', () => disconnected],
    ['missing', (): null => null],
    [
      'without expiration',
      () => ({ ...active(MINUTE), tokenExpiration: null as Date | null }),
    ],
  ])('ends without refreshing a %s channel', async (_name, integration) => {
    lookupActivities.getIntegrationsById.mockResolvedValueOnce(integration());

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe(false);
    expect(refreshActivities.scheduledRefreshToken).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('waits for a refresh still in flight instead of ending on an expired token', async () => {
    lookupActivities.getIntegrationsById
      // expired: a v1 activity left by the migration is refreshing right now
      .mockResolvedValueOnce(active(-MINUTE))
      // ... and stored the new pair while v2 waited
      .mockResolvedValueOnce(active(60 * MINUTE))
      .mockResolvedValueOnce(disconnected);

    await refreshTokenWorkflowV2(args);

    expect(sleep).toHaveBeenNthCalledWith(1, 11 * MINUTE);
    // planned from the new expiration: 60 - 2.5 - 11
    expect(sleep).toHaveBeenNthCalledWith(2, 46.5 * MINUTE);
    expect(refreshActivities.scheduledRefreshToken).not.toHaveBeenCalled();
  });

  it('refreshes an expired token that nobody refreshed during the wait', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(-MINUTE))
      .mockResolvedValueOnce(active(-MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken.mockResolvedValue({});

    await refreshTokenWorkflowV2(args);

    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(11 * MINUTE);
    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
  });

  it('retries an expired token with the usual pauses when the refresh fails transiently', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(-MINUTE))
      .mockResolvedValueOnce(active(-MINUTE))
      .mockResolvedValueOnce(active(-MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken
      .mockRejectedValueOnce(new Error('VK ID refresh failed after retries'))
      .mockResolvedValueOnce({});

    await refreshTokenWorkflowV2(args);

    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([
      11 * MINUTE,
      15 * MINUTE,
    ]);
  });

  it('ends when its own refresh left an expired token unchanged', async () => {
    lookupActivities.getIntegrationsById.mockResolvedValue(active(-MINUTE));
    refreshActivities.scheduledRefreshToken.mockResolvedValue({});

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe(false);
    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
  });

  it('refreshes an expired token right away when continued in the middle of retries', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(-MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken.mockResolvedValue({});

    await refreshTokenWorkflowV2({ ...args, retrying: true });

    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('keeps retrying the carried expiration when continued in the middle of retries', async () => {
    lookupActivities.getIntegrationsById
      .mockResolvedValueOnce(active(50 * MINUTE))
      .mockResolvedValueOnce(disconnected);
    refreshActivities.scheduledRefreshToken.mockResolvedValue({});

    await refreshTokenWorkflowV2({
      ...args,
      retrying: true,
      plannedExpiration: T0 + 50 * MINUTE,
    });

    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('plans a pair stored while continuing as new instead of refreshing it', async () => {
    lookupActivities.getIntegrationsById
      // a post stored a fresh pair after the last failed attempt
      .mockResolvedValueOnce(active(120 * MINUTE))
      .mockResolvedValueOnce(disconnected);

    await refreshTokenWorkflowV2({
      ...args,
      retrying: true,
      plannedExpiration: T0 + 50 * MINUTE,
    });

    expect(refreshActivities.scheduledRefreshToken).not.toHaveBeenCalled();
    // planned for 120 - 2.5
    expect(sleep).toHaveBeenCalledWith(117.5 * MINUTE);
  });

  it('continues as new when Temporal suggests it, to keep the history small', async () => {
    lookupActivities.getIntegrationsById.mockResolvedValue(active(50 * MINUTE));
    refreshActivities.scheduledRefreshToken.mockImplementation(async () => {
      info.continueAsNewSuggested = true;
      return {};
    });
    continueAsNew.mockResolvedValue('continued');

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe('continued');
    expect(continueAsNew).toHaveBeenCalledWith(args);
  });

  it('continues as new during a long outage and keeps retrying in the next run', async () => {
    lookupActivities.getIntegrationsById.mockResolvedValue(active(50 * MINUTE));
    refreshActivities.scheduledRefreshToken.mockRejectedValue(
      new Error('VK ID refresh failed after retries')
    );
    continueAsNew.mockResolvedValue('continued');

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe('continued');

    // bounded even if Temporal never suggests it
    expect(
      refreshActivities.scheduledRefreshToken.mock.calls.length
    ).toBeLessThan(200);
    expect(continueAsNew).toHaveBeenCalledWith({
      ...args,
      retrying: true,
      plannedExpiration: T0 + 50 * MINUTE,
    });
  });

  it('continues as new on Temporal suggestion during the 15 minute retries', async () => {
    lookupActivities.getIntegrationsById.mockResolvedValue(active(50 * MINUTE));
    refreshActivities.scheduledRefreshToken.mockImplementation(async () => {
      info.continueAsNewSuggested = true;
      throw new Error('VK ID refresh failed after retries');
    });
    continueAsNew.mockResolvedValue('continued');

    await expect(refreshTokenWorkflowV2(args)).resolves.toBe('continued');
    expect(refreshActivities.scheduledRefreshToken).toHaveBeenCalledTimes(1);
    expect(continueAsNew).toHaveBeenCalledWith({
      ...args,
      retrying: true,
      plannedExpiration: T0 + 50 * MINUTE,
    });
  });
});
