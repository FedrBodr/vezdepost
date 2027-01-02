import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import {
  IntegrationManager,
  socialIntegrationList,
} from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationTriggerTool } from '@gitroom/nestjs-libraries/chat/tools/integration.trigger.tool';
import { IntegrationsController } from '@gitroom/backend/api/routes/integrations.controller';
import { PublicIntegrationsController } from '@gitroom/backend/public-api/routes/v1/public.integrations.controller';
import { IntegrationsActivity } from '@gitroom/orchestrator/activities/integrations.activity';
import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));

vi.mock('@gitroom/nestjs-libraries/chat/auth.context', () => ({
  checkAuth: vi.fn(),
}));

const opened = {
  id: 'channel',
  organizationId: 'org',
  name: 'Channel',
  type: 'social',
  providerIdentifier: 'discord',
  internalId: 'internal',
  rootInternalId: 'internal',
  additionalSettings: '[]',
  tokenExpiration: new Date('2999-01-01'),
  deletedAt: null as Date | null,
  token: 'access-fixture',
  refreshToken: 'refresh-fixture',
  customInstanceDetails: 'details-fixture',
};

// every place that hands the credentials to a provider gets this row
let row: typeof opened & { inBetweenSteps?: boolean };
let stored: string;
let provider: Record<string, any>;
let repository: Record<string, any>;
let manager: Record<string, any>;

beforeEach(() => {
  vi.stubEnv(
    'INTEGRATION_SECRETS_KEYS',
    Buffer.alloc(32, 1).toString('base64')
  );
  vi.stubEnv('STRIPE_SECRET_KEY', '');
  row = {
    ...opened,
    token: AuthService.sealSecret(opened.token, 'token')!,
    refreshToken: AuthService.sealSecret(opened.refreshToken, 'refreshToken')!,
    customInstanceDetails: AuthService.sealSecret(
      opened.customInstanceDetails,
      'customInstanceDetails'
    )!,
  };
  stored = JSON.stringify(row);
  provider = {
    identifier: 'discord',
    refreshToken: vi.fn().mockResolvedValue({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresIn: 10,
    }),
  };
  repository = {
    getIntegrationById: vi.fn().mockResolvedValue(row),
    needsToBeRefreshed: vi.fn().mockResolvedValue([row]),
    createOrUpdateIntegration: vi.fn(),
    updateIntegration: vi.fn().mockResolvedValue({ id: 'channel' }),
    checkForDeletedOnceAndUpdate: vi.fn(),
  };
  manager = {
    getSocialIntegration: vi.fn(() => provider),
    isSocialIntegrationAllowedForOrg: vi.fn(() => true),
  };
});

const integrationService = () =>
  new IntegrationService(
    repository as never,
    {} as never,
    manager as never,
    {} as never,
    { startRefreshWorkflow: vi.fn() } as never,
    {} as never,
    { getOrgById: async () => ({ id: 'org', deletedAt: null }) } as never
  );

const post = () => ({
  id: 'post',
  releaseId: 'release',
  releaseURL: 'https://release.example',
  settings: '{}',
  integration: row,
});

const postsService = (stored: object) =>
  new PostsService(
    {
      getPostById: vi.fn().mockResolvedValue(stored),
      updateReleaseId: vi.fn(),
    } as never,
    manager as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never
  );

const postActivity = () => {
  const activity = new PostActivity(
    {} as never,
    {} as never,
    manager as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never
  );
  vi.spyOn(activity as any, 'preparePostDetails').mockResolvedValue([]);
  return activity;
};

const controller = () =>
  new IntegrationsController(
    manager as never,
    integrationService(),
    {} as never,
    {} as never
  );

const spy = (name: string, result: unknown = []) =>
  (provider[name] = vi.fn().mockResolvedValue(result));

const org = { id: 'org' } as never;
const discordChannels = () =>
  vi
    .spyOn(
      socialIntegrationList.find((p) => p.identifier === 'discord') as any,
      'channels'
    )
    .mockResolvedValue([]);

describe.each(['sealed', 'plain'])(
  'a provider call gets opened credentials, a %s row stays as stored',
  (format) => {
    beforeEach(() => {
      if (format === 'plain') {
        Object.assign(row, opened);
        stored = JSON.stringify(row);
      }
    });

    const cases: [
      string,
      () => Promise<{ call: ReturnType<typeof vi.fn>; args: unknown[] }>
    ][] = [
      [
        'RefreshIntegrationService.refresh',
        async () => {
          await new RefreshIntegrationService(
            manager as never,
            integrationService(),
            {} as never
          ).refresh(row as never);
          return { call: provider.refreshToken, args: ['refresh-fixture'] };
        },
      ],
      [
        'IntegrationService.refreshTokens',
        async () => {
          await integrationService().refreshTokens();
          return { call: provider.refreshToken, args: ['refresh-fixture'] };
        },
      ],
      [
        'IntegrationService.saveProviderPage',
        async () => {
          row.inBetweenSteps = true;
          stored = JSON.stringify(row);
          const call = spy('fetchPageInformation', {
            id: 'page',
            access_token: 'page-access',
          });
          await integrationService().saveProviderPage('org', 'channel', {});
          // the repository takes opened values only
          expect(repository.updateIntegration).toHaveBeenCalledWith(
            'channel',
            expect.objectContaining({
              token: 'page-access',
              refreshToken: 'refresh-fixture',
            })
          );
          return { call, args: ['access-fixture', {}] };
        },
      ],
      [
        'IntegrationService.checkAnalytics',
        async () => {
          const call = spy('analytics');
          await integrationService().checkAnalytics(org, 'channel', '7');
          return { call, args: ['internal', 'access-fixture', 7] };
        },
      ],
      [
        'IntegrationService.processInternalPlug',
        async () => {
          manager.getInternalPlugs = () => ({
            internalPlugs: [{ identifier: 'plug', methodName: 'repost' }],
          });
          const call = spy('repost');
          await integrationService().processInternalPlug({
            post: 'post',
            originalIntegration: 'channel',
            integration: 'channel',
            plugName: 'plug',
            orgId: 'org',
            delay: 0,
            information: {},
          });
          return { call, args: [opened, opened, 'post', {}] };
        },
      ],
      [
        'IntegrationService.processPlugs',
        async () => {
          repository.getPlug = vi.fn().mockResolvedValue({
            plugFunction: 'autoRepost',
            data: '[]',
            integration: row,
          });
          const call = spy('autoRepost', true);
          await integrationService().processPlugs({
            plugId: 'plug',
            postId: 'post',
            delay: 0,
            totalRuns: 1,
            currentRun: 1,
          });
          return { call, args: [opened, 'post', {}] };
        },
      ],
      [
        'PostsService.getMissingContent',
        async () => {
          const call = spy('missing');
          await postsService({
            ...post(),
            releaseId: 'missing',
          }).getMissingContent('org', 'post');
          return { call, args: ['internal', 'access-fixture'] };
        },
      ],
      [
        'PostsService.updateReleaseId',
        async () => {
          const call = spy('releaseUrl', 'https://release.example');
          await postsService({
            ...post(),
            releaseId: 'missing',
          }).updateReleaseId('org', 'post', 'release');
          return { call, args: ['access-fixture', 'release', opened] };
        },
      ],
      [
        'PostsService.getReleaseURL',
        async () => {
          const call = spy('resolveReleaseId', undefined);
          await postsService(post()).getReleaseURL('org', 'post');
          return {
            call,
            args: [
              'access-fixture',
              'release',
              opened,
              {},
              'https://release.example',
            ],
          };
        },
      ],
      [
        'PostsService.checkPostAnalytics',
        async () => {
          const call = spy('postAnalytics');
          await postsService(post()).checkPostAnalytics('org', 'post', 7);
          return { call, args: ['internal', 'access-fixture', 'release', 7] };
        },
      ],
      [
        'PostActivity.postSocial',
        async () => {
          const call = spy('post');
          await postActivity().postSocial(row as never, []);
          return { call, args: ['internal', 'access-fixture', [], opened] };
        },
      ],
      [
        'PostActivity.postSocialPending',
        async () => {
          const call = spy('postPending');
          await postActivity().postSocialPending(row as never, []);
          return { call, args: ['internal', 'access-fixture', [], opened] };
        },
      ],
      [
        'PostActivity.postComment',
        async () => {
          const call = spy('comment');
          await postActivity().postComment('p', undefined, row as never, []);
          return {
            call,
            args: ['internal', 'p', undefined, 'access-fixture', [], opened],
          };
        },
      ],
      [
        'PostActivity.checkPostStatus',
        async () => {
          const call = spy('checkPostStatus', { status: 'pending' });
          await postActivity().checkPostStatus(row as never, { a: 1 });
          return { call, args: ['access-fixture', { a: 1 }, opened] };
        },
      ],
      [
        'PostActivity.finalizePost',
        async () => {
          const call = spy('finalizePost', { status: 'pending' });
          await postActivity().finalizePost(row as never, { a: 1 });
          return { call, args: ['access-fixture', { a: 1 }, opened] };
        },
      ],
      [
        'IntegrationManager.resolveCapabilitiesV2',
        async () => {
          const real = new IntegrationManager();
          const discord = real.getSocialIntegration('discord');
          const call = vi.fn().mockResolvedValue(undefined);
          vi.spyOn(real, 'getSocialIntegration').mockReturnValue(
            Object.assign(Object.create(discord), {
              fetchCapabilityRuntime: call,
            })
          );
          await real.resolveCapabilitiesV2({
            providerName: 'discord',
            settings: {},
            media: [],
            integration: row as never,
          });
          return { call, args: [opened, {}] };
        },
      ],
      [
        'IntegrationsController.setNickname, picture',
        async () => {
          repository.updateNameAndUrl = vi.fn();
          const call = spy('changeProfilePicture', { url: '' });
          await controller().setNickname(org, 'channel', {
            name: 'n',
            picture: 'p',
          });
          return { call, args: ['internal', 'access-fixture', 'p'] };
        },
      ],
      [
        'IntegrationsController.setNickname, name',
        async () => {
          repository.updateNameAndUrl = vi.fn();
          const call = spy('changeNickname', { name: '' });
          await controller().setNickname(org, 'channel', {
            name: 'n',
            picture: 'p',
          });
          return { call, args: ['internal', 'access-fixture', 'n'] };
        },
      ],
      [
        'IntegrationsController.functionIntegration',
        async () => {
          const call = spy('channels');
          await controller().functionIntegration(org, {
            id: 'channel',
            name: 'channels',
            data: {},
          } as never);
          return { call, args: ['access-fixture', {}, 'internal', opened] };
        },
      ],
      [
        'PublicIntegrationsController.triggerIntegrationTool',
        async () => {
          const call = discordChannels();
          const api = Object.assign(
            Object.create(PublicIntegrationsController.prototype),
            {
              _integrationService: integrationService(),
              _integrationManager: new IntegrationManager(),
            }
          ) as PublicIntegrationsController;
          await api.triggerIntegrationTool(org, 'channel', {
            methodName: 'channels',
            data: {},
          });
          return {
            call: call as never,
            args: ['access-fixture', {}, 'internal', opened],
          };
        },
      ],
      [
        'IntegrationTriggerTool',
        async () => {
          const call = discordChannels();
          await (
            new IntegrationTriggerTool(
              new IntegrationManager(),
              integrationService(),
              {} as never
            ).run() as any
          ).execute(
            {
              integrationId: 'channel',
              methodName: 'channels',
              dataSchema: [],
            },
            { requestContext: new Map([['organization', '{"id":"org"}']]) }
          );
          return {
            call: call as never,
            args: ['access-fixture', {}, 'internal', opened],
          };
        },
      ],
    ];

    it.each(cases)('%s', async (_name, run) => {
      const { call, args } = await run();

      expect(call).toHaveBeenCalledExactlyOnceWith(...args);
      expect(JSON.stringify(row)).toBe(stored);
    });
  }
);

describe('credentials that cannot be read', () => {
  const unreadable = { name: 'SecretUnreadableError' };
  let setBetweenSteps: ReturnType<typeof vi.fn>;
  let refreshNeeded: ReturnType<typeof vi.fn>;
  let informAboutRefreshError: ReturnType<typeof vi.fn>;
  let inAppNotification: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv(
      'INTEGRATION_SECRETS_KEYS',
      Buffer.alloc(32, 9).toString('base64')
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setBetweenSteps = vi.fn();
    refreshNeeded = vi.fn();
    informAboutRefreshError = vi.fn();
    inAppNotification = vi.fn().mockResolvedValue(undefined);
  });

  const refreshService = () =>
    Object.assign(
      new RefreshIntegrationService(
        manager as never,
        { refreshNeeded, informAboutRefreshError } as never,
        {} as never
      ),
      { setBetweenSteps }
    );

  const refreshingActivity = (refresh: object) =>
    new PostActivity(
      {} as never,
      { inAppNotification } as never,
      manager as never,
      {} as never,
      refresh as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );

  it.each(['refreshToken', 'refreshTokenWithCause'] as const)(
    '%s ends with one notification, the channel stays connected',
    async (name) => {
      await expect(
        refreshingActivity(refreshService())[name](row as never, 'cause')
      ).resolves.toBe(false);

      expect(inAppNotification).toHaveBeenCalledExactlyOnceWith(
        'org',
        expect.stringContaining('discord'),
        expect.stringContaining('stays connected'),
        true,
        false,
        'info'
      );
      expect(provider.refreshToken).not.toHaveBeenCalled();
      expect(setBetweenSteps).not.toHaveBeenCalled();
      expect(refreshNeeded).not.toHaveBeenCalled();
      expect(informAboutRefreshError).not.toHaveBeenCalled();
    }
  );

  it('a failed notification does not bring the error back', async () => {
    inAppNotification.mockRejectedValue(new Error('down'));
    await expect(
      refreshingActivity(refreshService()).refreshToken(row as never)
    ).resolves.toBe(false);
  });

  it.each(['refreshToken', 'refreshTokenWithCause'] as const)(
    '%s still marks the channel for any other failure',
    async (name) => {
      const refresh = vi.fn().mockRejectedValue(new Error('down'));
      await expect(
        refreshingActivity({ refresh, setBetweenSteps })[name](
          row as never,
          'cause'
        )
      ).resolves.toBe(false);
      expect(setBetweenSteps).toHaveBeenCalledOnce();
    }
  );

  it.each([
    ['postSocial', () => postActivity().postSocial(row as never, [])],
    [
      'postSocialPending',
      () => postActivity().postSocialPending(row as never, []),
    ],
    [
      'postComment',
      () => postActivity().postComment('p', undefined, row as never, []),
    ],
  ])('%s says that nothing was published', async (_name, run) => {
    spy('post');
    spy('comment');

    await expect(run()).rejects.toMatchObject({
      type: 'bad_body',
      message: expect.stringContaining('nothing was published'),
    });
    expect(provider.post).not.toHaveBeenCalled();
    expect(provider.comment).not.toHaveBeenCalled();
  });

  it.each(['checkPostStatus', 'finalizePost'] as const)(
    '%s leaves the outcome unknown: the post may be out',
    async (name) => {
      spy(name);
      await expect(
        postActivity()[name](row as never, {})
      ).rejects.toMatchObject(unreadable);
      expect(provider[name]).not.toHaveBeenCalled();
    }
  );

  it('the scheduled refresh is retried later, the channel stays connected', async () => {
    await expect(
      new IntegrationsActivity(
        {} as never,
        refreshService() as never
      ).scheduledRefreshToken(row as never)
    ).rejects.toMatchObject(unreadable);
    expect(refreshNeeded).not.toHaveBeenCalled();
    expect(informAboutRefreshError).not.toHaveBeenCalled();
  });

  it('the refresh command stops before it marks the channel', async () => {
    repository.refreshNeeded = vi.fn();
    await expect(integrationService().refreshTokens()).rejects.toMatchObject(
      unreadable
    );
    expect(repository.refreshNeeded).not.toHaveBeenCalled();
  });

  it('one channel keeps the default limits and does not fail the list', async () => {
    const real = new IntegrationManager();
    const call = vi.fn();
    vi.spyOn(real, 'getSocialIntegration').mockReturnValue(
      Object.assign(Object.create(real.getSocialIntegration('discord')), {
        fetchCapabilityRuntime: call,
      })
    );

    await expect(
      real.resolveCapabilitiesV2({
        providerName: 'discord',
        settings: {},
        media: [],
        integration: row as never,
      })
    ).resolves.toMatchObject({ identifier: 'discord' });
    expect(call).not.toHaveBeenCalled();
  });
});

describe('an activity that refreshes the credentials', () => {
  const refreshed = {
    id: 'internal',
    name: 'Channel',
    accessToken: 'new-access-fixture',
    refreshToken: 'new-refresh-fixture',
    expiresIn: 10,
  };
  const run = (
    name: 'refreshToken' | 'refreshTokenWithCause' | 'scheduledRefreshToken',
    refresh: () => Promise<unknown>
  ): Promise<any> =>
    name === 'scheduledRefreshToken'
      ? new IntegrationsActivity(
          {} as never,
          { refresh } as never
        ).scheduledRefreshToken(row as never)
      : new PostActivity(
          {} as never,
          {} as never,
          manager as never,
          {} as never,
          { refresh } as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never
        )[name](row as never, 'cause');
  const names = [
    'refreshToken',
    'refreshTokenWithCause',
    'scheduledRefreshToken',
  ] as const;

  it.each(names)('%s returns them sealed to the workflow', async (name) => {
    const result = await run(name, async () => refreshed);

    expect(JSON.stringify(result)).not.toContain('-fixture');
    // the workflow puts accessToken into post.integration.token
    expect(AuthService.openSecret(result.accessToken, 'token')).toBe(
      'new-access-fixture'
    );
    expect(AuthService.openSecret(result.refreshToken, 'refreshToken')).toBe(
      'new-refresh-fixture'
    );
    expect(result).toMatchObject({ id: 'internal', expiresIn: 10 });
  });

  it.each(names)('%s keeps an empty answer empty', async (name) => {
    await expect(run(name, async () => false)).resolves.toBe(false);
    await expect(
      run(name, async () => ({
        ...refreshed,
        accessToken: '',
        refreshToken: '',
      }))
    ).resolves.toMatchObject({ accessToken: '', refreshToken: '' });
  });
});
