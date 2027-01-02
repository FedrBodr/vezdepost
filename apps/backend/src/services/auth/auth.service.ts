import { Injectable } from '@nestjs/common';
import { Provider, User } from '@prisma/client';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { LoginUserDto } from '@gitroom/nestjs-libraries/dtos/auth/login.user.dto';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import {
  OrganizationService,
  TEAM_INVITE_PURPOSE,
} from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';
import { AuthProviderManager } from '@gitroom/backend/services/auth/providers/providers.manager';
import dayjs from 'dayjs';
import { ForgotReturnPasswordDto } from '@gitroom/nestjs-libraries/dtos/auth/forgot-return.password.dto';
import { EmailService } from '@gitroom/nestjs-libraries/services/email.service';
import { NewsletterService } from '@gitroom/nestjs-libraries/newsletter/newsletter.service';
import { FirstTouch } from '@gitroom/helpers/utils/first.touch';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { OnboardingStarter } from '@gitroom/nestjs-libraries/temporal/onboarding.starter';

const ACTIVATION_PURPOSE = 'activate';
const PASSWORD_RESET_PURPOSE = 'password_reset';
// not shorter than the lifetime of an invite link
const INVITE_TTL_SECONDS = 60 * 60 * 24 * 2;

type TeamInvite = {
  email: string;
  role: 'USER' | 'ADMIN';
  orgId: string;
  id: string;
};

const activationEmailHtml = (jwt: string) =>
  `Чтобы активировать аккаунт, перейдите по <a href="${process.env.FRONTEND_URL}/auth/activate/${jwt}">ссылке</a>.`;

@Injectable()
export class AuthService {
  constructor(
    private _userService: UsersService,
    private _organizationService: OrganizationService,
    private _emailService: EmailService,
    private _providerManager: AuthProviderManager,
    private _onboardingStarter: OnboardingStarter
  ) {}
  private async isRegistrationOpen(provider: string) {
    if (
      process.env.DISABLE_REGISTRATION !== 'true' ||
      provider === Provider.GENERIC
    ) {
      return true;
    }

    return (await this._organizationService.getCount()) === 0;
  }

  // an invite of the first organization opens registration where it is closed
  async canRegister(provider: string, invite?: boolean | TeamInvite) {
    return (
      (await this.isRegistrationOpen(provider)) ||
      (!!invite &&
        typeof invite !== 'boolean' &&
        (await this._organizationService.canInviteNewUser(
          invite.id,
          invite.orgId
        )))
    );
  }

  /** Creates the account, or throws when registration is closed to this person. */
  private async createAccount(
    body: Parameters<OrganizationService['createOrgAndUser']>[0],
    ip: string,
    userAgent: string,
    invite?: boolean | TeamInvite,
    signupSource?: FirstTouch
  ) {
    const create = () =>
      this._organizationService.createOrgAndUser(
        body,
        ip,
        userAgent,
        signupSource
      );

    if (await this.isRegistrationOpen(body.provider)) {
      return create();
    }

    if (
      !invite ||
      typeof invite === 'boolean' ||
      // an invite sent by email works only for that email
      typeof (invite.email ?? '') !== 'string' ||
      (invite.email &&
        invite.email.toLowerCase() !== body.email?.toLowerCase()) ||
      !(await this._organizationService.canInviteNewUser(
        invite.id,
        invite.orgId
      ))
    ) {
      throw new Error('Registration is disabled');
    }

    // one invite opens one account, also for simultaneous requests
    const claim = `invite-registration:${invite.id}`;
    if (!(await ioRedis.set(claim, '1', 'EX', INVITE_TTL_SECONDS, 'NX'))) {
      throw new Error('Registration is disabled');
    }

    try {
      return await create();
    } catch (err: any) {
      // only a taken email proves that nothing was created
      if (err?.code === 'P2002') {
        await ioRedis.del(claim).catch(() => 0);
      }
      throw err;
    }
  }

  async routeAuth(
    provider: Provider,
    body: CreateOrgUserDto | LoginUserDto,
    ip: string,
    userAgent: string,
    addToOrg?: boolean | TeamInvite,
    signupSource?: FirstTouch
  ) {
    if (provider === Provider.LOCAL) {
      if (process.env.DISALLOW_PLUS && body.email.includes('+')) {
        throw new Error('Email with plus sign is not allowed');
      }
      if (body instanceof CreateOrgUserDto) {
        body.email = body.email.toLowerCase();
      }
      const user = await this._userService.getUserByEmail(body.email);
      if (body instanceof CreateOrgUserDto) {
        if (user) {
          throw new Error('Email already exists');
        }

        const create = await this.createAccount(
          body,
          ip,
          userAgent,
          addToOrg,
          signupSource
        );

        const addedOrg =
          addToOrg && typeof addToOrg !== 'boolean'
            ? await this._organizationService.addUserToOrg(
                create.users[0].user.id,
                addToOrg.id,
                addToOrg.orgId,
                addToOrg.role
              )
            : false;

        await this._onboardingStarter.startForNewUser(
          create.id,
          create.users[0].user.id
        );

        const obj = { addedOrg, jwt: await this.jwt(create.users[0].user) };
        if (this._emailService.activationRequired()) {
          await this._emailService.sendEmailSync(
            body.email,
            'Подтвердите адрес почты',
            activationEmailHtml(this.activationToken(create.users[0].user))
          );
        }
        return obj;
      }

      if (!user || !AuthChecker.comparePassword(body.password, user.password)) {
        throw new Error('Invalid user name or password');
      }

      if (!user.activated) {
        throw new Error('User is not activated');
      }

      return { addedOrg: false, jwt: await this.jwt(user) };
    }

    const user = await this.loginOrRegisterProvider(
      provider,
      body as CreateOrgUserDto,
      ip,
      userAgent,
      addToOrg,
      signupSource
    );

    const addedOrg =
      addToOrg && typeof addToOrg !== 'boolean'
        ? await this._organizationService.addUserToOrg(
            user.id,
            addToOrg.id,
            addToOrg.orgId,
            addToOrg.role
          )
        : false;
    return { addedOrg, jwt: await this.jwt(user) };
  }

  // Invite links sent before the purpose-bound tokens were signed with
  // JWT_SECRET itself; they keep working until their 2-day timeLimit passes.
  private readInviteToken(cookie: string) {
    try {
      return AuthChecker.verifyPurposeJWT<Record<string, unknown>>(
        TEAM_INVITE_PURPOSE,
        cookie
      );
    } catch {
      return AuthChecker.verifyJWT(cookie) as Record<string, unknown>;
    }
  }

  public getOrgFromCookie(cookie?: string) {
    if (!cookie) {
      return false;
    }

    try {
      const { email, role, orgId, id, timeLimit } =
        this.readInviteToken(cookie);
      if (
        typeof orgId !== 'string' ||
        typeof id !== 'string' ||
        (role !== 'USER' && role !== 'ADMIN') ||
        typeof timeLimit !== 'string' ||
        !dayjs(timeLimit).isAfter(dayjs())
      ) {
        return false;
      }

      return { email, role, orgId, id } as TeamInvite;
    } catch (err) {
      return false;
    }
  }

  private async loginOrRegisterProvider(
    provider: Provider,
    body: CreateOrgUserDto,
    ip: string,
    userAgent: string,
    addToOrg?: boolean | TeamInvite,
    signupSource?: FirstTouch
  ) {
    const providerInstance = this._providerManager.getProvider(provider);
    const providerUser = await providerInstance.getUser(body.providerToken);

    if (!providerUser) {
      throw new Error('Invalid provider token');
    }

    const user = await this._userService.getUserByProvider(
      providerUser.id,
      provider
    );
    if (user) {
      return user;
    }

    const create = await this.createAccount(
      {
        company: body.company,
        email: providerUser.email,
        password: '',
        provider,
        providerId: providerUser.id,
        datafast_visitor_id: body.datafast_visitor_id,
      },
      ip,
      userAgent,
      addToOrg,
      signupSource
    );

    this._track('register', providerUser.email, body.datafast_visitor_id).catch(
      (err) => {}
    );

    await NewsletterService.register(providerUser.email);

    await this._onboardingStarter.startForNewUser(
      create.id,
      create.users[0].user.id
    );

    try {
      if (providerInstance?.postRegistration) {
        await providerInstance.postRegistration(body.providerToken, create.id);
      }
    } catch (err) {
      // Don't fail registration if postRegistration fails
    }

    return create.users[0].user;
  }

  private async _track(
    name: string,
    email: string,
    datafast_visitor_id: string
  ) {
    if (email && datafast_visitor_id && process.env.DATAFAST_API_KEY) {
      try {
        await fetch('https://datafa.st/api/v1/goals', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.DATAFAST_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            datafast_visitor_id: datafast_visitor_id,
            name: name,
            metadata: {
              email,
            },
          }),
        });
      } catch (err) {}
    }
  }

  async forgot(email: string) {
    const user = await this._userService.getUserByEmail(email);
    if (!user || user.providerName !== Provider.LOCAL) {
      return false;
    }

    const resetValues = AuthChecker.signPurposeJWT(
      PASSWORD_RESET_PURPOSE,
      { id: user.id, sessionsValidAfter: user.sessionsValidAfter },
      '20m'
    );

    await this._emailService.sendEmailSync(
      user.email,
      'Сброс пароля',
      `Вы запросили сброс пароля.<br />Чтобы задать новый пароль, перейдите по <a href="${process.env.FRONTEND_URL}/auth/forgot/${resetValues}">ссылке</a>.<br />Ссылка действует 20 минут. Если вы не запрашивали сброс, просто проигнорируйте это письмо.`
    );
  }

  async forgotReturn(body: ForgotReturnPasswordDto, session?: string) {
    let user: { id?: string; sessionsValidAfter?: string | null };
    try {
      user = AuthChecker.verifyPurposeJWT<{
        id: string;
        sessionsValidAfter?: string | null;
      }>(PASSWORD_RESET_PURPOSE, body.token);
    } catch {
      return false;
    }
    if (typeof user.id !== 'string') {
      return false;
    }

    // asked before the change: a new password ends this session too
    const signedIn = session
      ? await this._userService.getUserBySession(session)
      : null;

    const changed = await this._userService.updatePassword(
      user.id,
      body.password,
      user.sessionsValidAfter ? new Date(user.sessionsValidAfter) : null
    );
    if (!changed) {
      return false;
    }

    if (!signedIn) {
      return {};
    }
    if (signedIn.id !== user.id) {
      return { account: 'other' as const };
    }

    const current = await this._userService.getUserById(user.id);
    return current
      ? { account: 'current' as const, jwt: await this.jwt(current) }
      : {};
  }

  // Activation links sent before the purpose-bound tokens were legacy session
  // tokens; they still activate a not-yet-activated account (the database
  // check below), but no longer work as a session on their own.
  private readActivationToken(code: string) {
    try {
      return AuthChecker.verifyPurposeJWT<{ id: string; email: string }>(
        ACTIVATION_PURPOSE,
        code
      );
    } catch {
      const legacy = AuthChecker.verifyJWT(code) as {
        id: string;
        activated?: boolean;
        email: string;
        providerName?: string;
      };
      // only the shape of a legacy activation link (a full user row)
      return legacy?.providerName && legacy.activated === false
        ? legacy
        : { id: '', email: '' };
    }
  }

  async activate(code: string, tracking: string) {
    const user = this.readActivationToken(code) as {
      id: string;
      activated?: boolean;
      email: string;
    };
    if (user.id && !user.activated) {
      const getUserAgain = await this._userService.getUserByEmail(user.email);
      if (getUserAgain.activated) {
        return false;
      }
      await this._userService.activateUser(user.id);
      this._track('register', user.email, tracking).catch((err) => {});
      await NewsletterService.register(user.email);
      // the session is signed from the stored account, like after a sign-in
      const activated = await this._userService.getUserById(user.id);
      return activated ? this.jwt(activated) : false;
    }

    return false;
  }

  async resendActivationEmail(email: string) {
    const user = await this._userService.getUserByEmail(email);

    if (!user) {
      throw new Error('User not found');
    }

    if (user.activated) {
      throw new Error('Account is already activated');
    }

    await this._emailService.sendEmailSync(
      user.email,
      'Подтвердите адрес почты',
      activationEmailHtml(this.activationToken(user))
    );

    return true;
  }

  oauthLink(provider: string, query?: any) {
    const providerInstance = this._providerManager.getProvider(provider);
    return providerInstance.generateLink(query);
  }

  async checkExists(
    provider: string,
    code: string,
    redirectUri?: string,
    state?: string,
    stateCookie?: string
  ) {
    // the mobile app passes redirect_uri and keeps no cookies, the web flow
    // never passes it, so the state nonce is only enforced for the web flow
    if (
      !process.env.NOT_SECURED &&
      !redirectUri &&
      (!state || state !== stateCookie)
    ) {
      throw new Error('Invalid state');
    }

    const providerInstance = this._providerManager.getProvider(provider);
    const token = await providerInstance.getToken(code, redirectUri);
    const user = await providerInstance.getUser(token);
    if (!user) {
      throw new Error('Invalid user');
    }
    const checkExists = await this._userService.getUserByProvider(
      user.id,
      provider as Provider
    );
    if (checkExists) {
      return { jwt: await this.jwt(checkExists) };
    }

    return { token };
  }

  private activationToken(user: Pick<User, 'id' | 'email'>) {
    return AuthChecker.signPurposeJWT(
      ACTIVATION_PURPOSE,
      { id: user.id, email: user.email },
      '7d'
    );
  }

  private async jwt(user: User) {
    if (user.password) {
      delete user.password;
    }
    return AuthChecker.signSessionJWT(user);
  }
}
