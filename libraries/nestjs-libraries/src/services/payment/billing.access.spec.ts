import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaController } from '@gitroom/backend/api/routes/media.controller';
import { NoAuthIntegrationsController } from '@gitroom/backend/api/routes/no.auth.integrations.controller';
import { UsersController } from '@gitroom/backend/api/routes/users.controller';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import { PoliciesGuard } from '@gitroom/backend/services/auth/permissions/permissions.guard';
import { PublicAuthMiddleware } from '@gitroom/backend/services/auth/public.auth.middleware';
import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';
import { GenerateImageTool } from '@gitroom/nestjs-libraries/chat/tools/generate.image.tool';
import { ClippingService } from '@gitroom/nestjs-libraries/database/prisma/clipping/clipping.service';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { OrganizationRepository } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.repository';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';

vi.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (key: string) =>
      key.startsWith('organization:')
        ? 'org-1'
        : key.startsWith('login:')
        ? 'verifier'
        : null,
    del: async () => 1,
  },
}));
vi.mock('@gitroom/nestjs-libraries/sentry/initialize.sentry', () => ({
  setSentryUserContext: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/chat/auth.context', () => ({
  checkAuth: vi.fn(),
}));

const settings = [
  'BILLING_PROVIDER',
  'STRIPE_PUBLISHABLE_KEY',
  'STRIPE_SECRET_KEY',
] as const;
type Settings = Partial<Record<(typeof settings)[number], string>>;

const off: [string, Settings][] = [['no settings', {}]];
const on: [string, Settings][] = [
  [
    'both Stripe keys',
    { STRIPE_PUBLISHABLE_KEY: 'pk', STRIPE_SECRET_KEY: 'sk' },
  ],
  ['BILLING_PROVIDER', { BILLING_PROVIDER: 'stripe' }],
  ['the publishable key alone', { STRIPE_PUBLISHABLE_KEY: 'pk' }],
  ['the secret key alone', { STRIPE_SECRET_KEY: 'sk' }],
];

// an organization without a subscription and without credits
const org = { id: 'org-1', isTrailing: true, users: [{ role: 'ADMIN' }] } as any;
const noCredits = { checkCredits: async () => ({ credits: 0 }) } as any;
const noSubscription = {
  getSubscription: async (): Promise<null> => null,
  getSubscriptionByOrganizationId: async (): Promise<null> => null,
} as any;
const none = {} as any;

const outcome = async (run: () => unknown) => {
  try {
    return await run();
  } catch (err: any) {
    return `throws ${err.status ?? err.message}`;
  }
};

const self = async () =>
  new UsersController(
    none, none, none,
    { canSeeApiKey: async () => false } as any,
    none, none, none, none
  ).getSelf({ id: 'user-1' } as any, org, { cookies: {}, headers: {} } as any);

const permissions = () =>
  new PermissionsService(
    noSubscription,
    none,
    { getIntegrationsList: async () => [{}] } as any,
    none
  );

const activity = () =>
  new PostActivity(
    {
      getPostById: async () => ({ id: 'post-1' }),
      getPostsRecursively: async () => [
        {
          id: 'post-1',
          image: '[]',
          settings: '{}',
          integration: { providerIdentifier: 'social' },
        },
      ],
    } as any,
    none,
    {
      getSocialIntegration: () => {
        throw new Error('reached the provider');
      },
    } as any,
    none, none, none, none,
    noSubscription,
    none
  );

// place, how to reach it, the answer without billing, the answer with billing
const places: [string, () => unknown, unknown, unknown][] = [
  [
    'media.controller: image generation',
    () =>
      new MediaController(
        { generateImage: async () => 'image' } as any,
        noCredits
      ).generateImage(org, none, 'prompt'),
    { output: 'data:image/png;base64,image' },
    false,
  ],
  [
    'generate.image.tool: image generation for the agent',
    async () => {
      const tool = new GenerateImageTool(
        {
          generateImage: async () => {
            throw new Error('reached the generator');
          },
        } as any,
        noCredits
      ).run() as any;
      const { error } = await tool.execute(
        { prompt: 'prompt' },
        { requestContext: { get: () => JSON.stringify(org) } }
      );
      return error.includes('No AI image credits') ? 'no credits' : 'generates';
    },
    'generates',
    'no credits',
  ],
  [
    'clipping.service: minutes left',
    () =>
      new ClippingService(
        none,
        noCredits,
        { getOrgByIdWithSubscription: async () => org } as any,
        none, none, none, none, none, none
      )['balance']('org-1'),
    180,
    0,
  ],
  [
    'no.auth.integrations.controller: known channel during a trial',
    () => {
      const provider = {
        authenticate: async () => ({ id: 'channel', name: 'Channel' }),
      };
      return new NoAuthIntegrationsController(
        {
          getAllowedSocialsIntegrations: () => ['social'],
          getSocialIntegration: () => provider,
          isSocialIntegrationAllowedForOrg: () => true,
        } as any,
        {
          checkPreviousConnections: async () => true,
          migrateIntegrationOnConnect: async (): Promise<void> => undefined,
          createOrUpdateIntegration: async () => {
            throw new Error('reached the save');
          },
        } as any,
        none,
        { getOrgById: async () => org } as any
      ).connectSocialMedia(
        'social',
        { state: 'state', code: 'code', timezone: '0' } as any,
        { cookies: { connect_oauth_state: 'state' } } as any
      );
    },
    'throws reached the save',
    'throws 412',
  ],
  [
    'integration.service: a channel above the limit',
    () =>
      new IntegrationService(
        {
          getIntegrationsList: async () => [{}],
          enableChannel: async () => 'enabled',
        } as any,
        none, none, none, none, none, none
      ).enableChannel('org-1', 1, 'channel'),
    'enabled',
    'throws You have reached the maximum number of channels',
  ],
  [
    'users.controller: totalChannels',
    async () => (await self()).totalChannels,
    10000,
    0,
  ],
  ['users.controller: tier', async () => (await self()).tier, 'ULTIMATE', 'FREE'],
  [
    'users.controller: isTrailing',
    async () => (await self()).isTrailing,
    false,
    true,
  ],
  [
    'permissions.service: tier',
    async () => (await permissions().getPackageOptions('org-1')).options.current,
    'PRO',
    'FREE',
  ],
  [
    'permissions.service: a new channel',
    async () =>
      (
        await permissions().check('org-1', new Date(), 'USER', [
          [AuthorizationActions.Create, Sections.CHANNEL],
        ])
      ).can(AuthorizationActions.Create, Sections.CHANNEL),
    true,
    false,
  ],
  [
    'permissions.guard: an admin action of a member',
    () =>
      new PoliciesGuard(
        {
          get: () => [[AuthorizationActions.Create, Sections.ADMIN]],
        } as any,
        permissions()
      ).canActivate({
        getHandler: () => none,
        switchToHttp: () => ({
          getRequest: () => ({
            path: '/settings/team',
            query: {},
            org: { ...org, users: [{ role: 'USER' }] },
          }),
        }),
      } as any),
    'throws 403',
    'throws 402',
  ],
  [
    'organization.repository: an invite to a STANDARD team',
    () =>
      new OrganizationRepository(
        {
          model: {
            organization: {
              findFirst: async () => ({
                subscription: { subscriptionTier: 'STANDARD' },
              }),
            },
          },
        } as any,
        { model: { userOrganization: { create: async () => 'joined' } } } as any,
        {
          model: {
            user: {
              findFirst: async (): Promise<null> => null,
              update: async () => none,
            },
          },
        } as any
      ).addUserToOrg('user-1', 'invite', 'org-1', 'USER'),
    'joined',
    false,
  ],
  [
    'organization.service: a team member added by an admin',
    () =>
      new OrganizationService(
        { getUsersByEmail: async (): Promise<unknown[]> => [] } as any,
        none
      )
        .addTeamMemberByEmail(org, { email: 'a@example.test' } as any)
        .catch((err) => err.message),
    'No Postiz account found for this email',
    'The organization plan does not include team members',
  ],
  [
    'public.auth.middleware: public API',
    async () => {
      let status = 200;
      const res = {
        status: (code: number) => {
          status = code;
          return { json: () => none };
        },
      };
      const next = vi.fn();
      await new PublicAuthMiddleware(
        { getOrgByApiKey: async () => org } as any,
        none
      ).use({ headers: { authorization: 'key' } } as any, res as any, next);
      return [status, next.mock.calls.length];
    },
    [200, 1],
    [401, 0],
  ],
  [
    'post.activity: getPost',
    () => activity().getPost('org-1', 'post-1'),
    { id: 'post-1' },
    false,
  ],
  [
    'post.activity: getPostsList',
    async () => (await activity().getPostsList('org-1', 'post-1')).length,
    1,
    0,
  ],
  [
    'post.activity: postSocial',
    () =>
      activity().postSocial(
        { organizationId: 'org-1', providerIdentifier: 'social' } as any,
        []
      ),
    'throws reached the provider',
    'throws No active subscription found for this organization.',
  ],
];

describe('access', () => {
  beforeEach(() => {
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const use = (values: Settings) =>
    settings.forEach((name) => vi.stubEnv(name, values[name] ?? ''));

  describe.each(off)('with %s', (_mode, values) => {
    it.each(places)('%s is open', async (_place, run, open) => {
      use(values);
      expect(await outcome(run)).toEqual(open);
    });
  });

  describe.each(on)('with %s', (_mode, values) => {
    it.each(places)('%s follows the plan', async (_place, run, _open, paid) => {
      use(values);
      expect(await outcome(run)).toEqual(paid);
    });
  });
});
