import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import dayjs from 'dayjs';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { AuthService } from '@gitroom/backend/services/auth/auth.service';
import { isCrossSiteCookieRequest } from '@gitroom/backend/services/auth/auth.middleware';
import { UsersController } from './users.controller';

vi.mock('@sentry/nestjs', () => ({ metrics: { count: vi.fn() } }));
vi.mock('@gitroom/nestjs-libraries/sentry/initialize.sentry', () => ({
  setSentryUserContext: vi.fn(),
}));
vi.mock('@gitroom/nestjs-libraries/chat/mastra.service', () => ({
  MastraService: class {},
}));

const user = { id: 'user-1', email: 'user@example.test' } as any;
const current = { id: 'org-1' } as any;
const invite = (fields: Record<string, unknown> = {}) =>
  AuthChecker.signPurposeJWT('team_invite', {
    email: '',
    role: 'USER',
    orgId: 'org-2',
    id: 'invite-1',
    invitedBy: 'admin-1',
    timeLimit: dayjs().add(1, 'day').format('YYYY-MM-DD HH:mm:ss'),
    ...fields,
  });
const request = ({
  cookies = {},
  headers = {},
}: {
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
} = {}) =>
  ({
    cookies,
    headers: { 'content-type': 'application/json', ...headers },
  } as any);

const setup = ({
  state = 'open' as string | false,
  joined = { state: 'joined', id: 'org-2' } as unknown,
} = {}) => {
  const details = {
    organization: 'Team',
    role: 'USER',
    invitedBy: 'admin@example.test',
  };
  const orgs = {
    getTeamInvite: vi.fn(async () => state && { state, ...details }),
    joinByInvite: vi.fn(async () => joined),
  };
  const controller = Object.assign(Object.create(UsersController.prototype), {
    _authService: Object.create(AuthService.prototype),
    _orgService: orgs,
  }) as UsersController;
  const cookies: Record<string, { value: string; options: any }> = {};
  const headers: Record<string, string> = {};
  const response: any = {
    cookie: (name: string, value: string, options: any): any => {
      cookies[name] = { value, options };
      return response;
    },
    header: (name: string, value: string): any => {
      headers[name] = value;
      return response;
    },
  };
  return { controller, orgs, response, cookies, headers, details };
};
const cleared = (cookie?: { value: string; options: any }) =>
  cookie?.value === '' && +cookie.options.expires === 0;

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'test-secret');
  vi.stubEnv('FRONTEND_URL', 'https://app.example.test');
  vi.stubEnv('NOT_SECURED', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('GET /user/invite', () => {
  it('is empty without an invite', async () => {
    const { controller, orgs, response, cookies } = setup();
    expect(await controller.getInvite(user, request(), response)).toEqual({
      invite: null,
    });
    expect(orgs.getTeamInvite).not.toHaveBeenCalled();
    expect(cookies).toEqual({});
  });

  it.each(['open', 'other_email'])(
    '%s: is shown until the person answers',
    async (state) => {
      const { controller, orgs, response, cookies, details } = setup({ state });
      expect(
        await controller.getInvite(
          user,
          request({ cookies: { org: invite() } }),
          response
        )
      ).toEqual({ invite: { id: 'invite-1', state, ...details } });
      expect(orgs.getTeamInvite).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          id: 'invite-1',
          orgId: 'org-2',
          invitedBy: 'admin-1',
        })
      );
      expect(cookies).toEqual({});
    }
  );

  it('is shown once to a member of the team', async () => {
    const { controller, response, cookies } = setup({ state: 'member' });
    expect(
      await controller.getInvite(
        user,
        request({ cookies: { org: invite() } }),
        response
      )
    ).toMatchObject({ invite: { state: 'member' } });
    expect(cleared(cookies.org)).toBe(true);
    expect(cookies.org.options).toMatchObject({
      domain: '.example.test',
      secure: true,
      httpOnly: true,
    });
  });

  it.each<[string, () => string, string | false]>([
    ['refused by the team', () => invite(), false],
    ['out of date', () => invite({ timeLimit: '2026-01-01 00:00:00' }), 'open'],
    ['any text', () => 'text', 'open'],
  ])('%s: is forgotten', async (_name, token, state) => {
    const { controller, response, cookies } = setup({ state });
    expect(
      await controller.getInvite(
        user,
        request({ cookies: { org: token() } }),
        response
      )
    ).toEqual({ invite: null });
    expect(cleared(cookies.org)).toBe(true);
  });

  it('is not shown to an admin who works under another name', async () => {
    const { controller, orgs, response, cookies } = setup();
    for (const impersonated of [
      { cookies: { org: invite(), impersonate: 'x' } },
      { cookies: { org: invite() }, headers: { impersonate: 'x' } },
    ]) {
      expect(
        await controller.getInvite(user, request(impersonated), response)
      ).toEqual({ invite: null });
    }
    expect(orgs.getTeamInvite).not.toHaveBeenCalled();
    expect(cookies).toEqual({});
  });

  it('comes in a header only where cookies do not reach the server', async () => {
    const { controller, orgs, response } = setup();
    const inHeader = request({ headers: { org: invite() } });
    expect(await controller.getInvite(user, inHeader, response)).toEqual({
      invite: null,
    });
    vi.stubEnv('NOT_SECURED', 'true');
    expect(await controller.getInvite(user, inHeader, response)).toMatchObject({
      invite: { state: 'open' },
    });
    expect(orgs.getTeamInvite).toHaveBeenCalledTimes(1);
  });
});

describe('POST /user/join-org', () => {
  it('adds the person who agreed and opens the team', async () => {
    const { controller, orgs, response, cookies } = setup();
    expect(
      await controller.joinOrg(
        user,
        current,
        'invite-1',
        undefined,
        request({ cookies: { org: invite() } }),
        response
      )
    ).toEqual({ state: 'joined', id: 'org-2' });
    expect(orgs.joinByInvite).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ id: 'invite-1', orgId: 'org-2' })
    );
    expect(cleared(cookies.org)).toBe(true);
    expect(cookies.showorg.value).toBe('org-2');
    expect(+cookies.showorg.options.expires).toBeGreaterThan(
      Date.now() + 364 * 86400000
    );
  });

  it('keeps the current team on a phone', async () => {
    const { controller, response, cookies } = setup();
    await controller.joinOrg(
      user,
      current,
      'invite-1',
      true,
      request({ cookies: { org: invite() } }),
      response
    );
    expect(cookies.showorg.value).toBe('org-1');
  });

  it('tells the page which team is open where cookies do not reach the server', async () => {
    vi.stubEnv('NOT_SECURED', 'true');
    const { controller, response, headers } = setup();
    await controller.joinOrg(
      user,
      current,
      'invite-1',
      undefined,
      request({ headers: { org: invite() } }),
      response
    );
    expect(headers.showorg).toBe('org-2');
  });

  it.each([
    ['other_email', { state: 'other_email' }, false],
    ['member', { state: 'member' }, true],
    [null, false, true],
  ] as const)('%s: opens nothing', async (state, joined, forgotten) => {
    const { controller, response, cookies } = setup({ joined });
    expect(
      await controller.joinOrg(
        user,
        current,
        'invite-1',
        undefined,
        request({ cookies: { org: invite() } }),
        response
      )
    ).toEqual({ state, id: null });
    expect(cookies.showorg).toBeUndefined();
    expect(cleared(cookies.org)).toBe(forgotten);
  });

  it.each(['invite-2', undefined])(
    'accepts only the invite the person was shown, not %s',
    async (shown) => {
      const { controller, orgs, response, cookies } = setup();
      expect(
        await controller.joinOrg(
          user,
          current,
          shown as string,
          undefined,
          request({ cookies: { org: invite() } }),
          response
        )
      ).toEqual({ state: 'changed', id: null });
      expect(orgs.joinByInvite).not.toHaveBeenCalled();
      expect(cookies).toEqual({});
    }
  );

  it('does nothing without an invite in the browser', async () => {
    const { controller, orgs, response } = setup();
    expect(
      await controller.joinOrg(
        user,
        current,
        'invite-1',
        undefined,
        request(),
        response
      )
    ).toEqual({ state: null, id: null });
    expect(orgs.joinByInvite).not.toHaveBeenCalled();
  });
});

describe('DELETE /user/invite', () => {
  it('forgets the invite', async () => {
    const { controller, orgs, response, cookies } = setup();
    controller.declineInvite(request({ cookies: { org: invite() } }), response);
    expect(cleared(cookies.org)).toBe(true);
    expect(orgs.joinByInvite).not.toHaveBeenCalled();
  });
});

describe('an answer to an invite', () => {
  const answers = [
    [
      'accept',
      (context: ReturnType<typeof setup>, req: any) =>
        context.controller.joinOrg(
          user,
          current,
          'invite-1',
          undefined,
          req,
          context.response
        ),
    ],
    [
      'decline',
      async (context: ReturnType<typeof setup>, req: any) =>
        context.controller.declineInvite(req, context.response),
    ],
  ] as const;

  it.each(['POST', 'DELETE'])('%s: comes from our own pages', (method) => {
    const from = (origin: string) =>
      isCrossSiteCookieRequest({
        method,
        cookies: { auth: 'token', org: invite() },
        headers: { origin },
      } as any);
    expect(from('https://app.example.test')).toBe(false);
    expect(from('https://another.test')).toBe(true);
  });

  it.each(answers)('%s: is a json request', async (_name, answer) => {
    const context = setup();
    const req = request({ cookies: { org: invite() } });
    req.headers['content-type'] = 'text/plain';
    await expect(answer(context, req)).rejects.toMatchObject({ status: 400 });
    expect(context.orgs.joinByInvite).not.toHaveBeenCalled();
    expect(context.cookies).toEqual({});
  });

  it.each(answers)(
    '%s: is not given under another name',
    async (_name, answer) => {
      const context = setup();
      const cookies = { org: invite(), impersonate: 'x' };
      await expect(answer(context, request({ cookies }))).rejects.toMatchObject(
        { status: 400 }
      );
      expect(context.orgs.joinByInvite).not.toHaveBeenCalled();
      expect(context.cookies).toEqual({});
    }
  );
});
