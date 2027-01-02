import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { HttpException, Injectable } from '@nestjs/common';
import { OrganizationRepository } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.repository';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { AddTeamMemberDto } from '@gitroom/nestjs-libraries/dtos/settings/add.team.member.dto';
import { AdminAddTeamMemberDto } from '@gitroom/nestjs-libraries/dtos/settings/admin.add.team.member.dto';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { isBillingEnabled } from '@gitroom/helpers/utils/is.billing.enabled';
import dayjs from 'dayjs';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { Organization, Role, ShortLinkPreference, User } from '@prisma/client';
import { AutopostService } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.service';
import { FirstTouch } from '@gitroom/helpers/utils/first.touch';

// Team invite links are signed with their own key, so they are accepted only
// as team invites and never by another token check.
export const TEAM_INVITE_PURPOSE = 'team_invite';
// not shorter than the lifetime of an invite link
export const INVITE_TTL_SECONDS = 60 * 60 * 24 * 2;
const REDIS_TIMEOUT = 3000;
// Where registration is closed: whose account the invite opened
export const inviteRegistrationKey = (id: string) =>
  `invite-registration:${id}`;

export type TeamInvite = {
  email: string;
  role: 'USER' | 'ADMIN';
  orgId: string;
  id: string;
  // links made before the inviter was written into them have none
  invitedBy?: string;
};

@Injectable()
export class OrganizationService {
  constructor(
    private _organizationRepository: OrganizationRepository,
    private _notificationsService: NotificationService
  ) {}
  async createOrgAndUser(
    body: Omit<CreateOrgUserDto, 'providerToken'> & { providerId?: string },
    ip: string,
    userAgent: string,
    signupSource?: FirstTouch
  ) {
    return this._organizationRepository.createOrgAndUser(
      body,
      this._notificationsService.emailActivationRequired(),
      ip,
      userAgent,
      signupSource
    );
  }

  async getCount() {
    return this._organizationRepository.getCount();
  }

  async createMaxUser(id: string, name: string, saasName: string, email: string) {
    return this._organizationRepository.createMaxUser(id, name, saasName, email);
  }

  async canInviteNewUser(inviteId: string, orgId: string) {
    return (
      (await this._organizationRepository.canInviteNewUser(inviteId, orgId)) &&
      !(await this.inTime(ioRedis.get(this.usedInviteKey(inviteId))))
    );
  }

  /** What the invite means for this person, or false when it is not valid. */
  async getTeamInvite(user: Pick<User, 'id' | 'email'>, invite: TeamInvite) {
    const { invitedBy } = invite;
    const named = invitedBy !== undefined;
    if (named && (typeof invitedBy !== 'string' || !invitedBy)) {
      return false as const;
    }

    const team = await this._organizationRepository.getInviteTeam(
      invite.orgId,
      [user.id, ...(named ? [invitedBy] : [])]
    );
    if (!team) {
      return false as const;
    }

    const inviter = named
      ? team.users.find((member) => member.userId === invitedBy)
      : undefined;
    const details = {
      organization: team.name,
      role: invite.role,
      invitedBy: inviter?.user.email || null,
    };

    if (team.users.some((member) => member.userId === user.id)) {
      return { state: 'member' as const, ...details };
    }

    if (
      (named &&
        (!inviter ||
          inviter.disabled ||
          (inviter.role !== Role.ADMIN &&
            inviter.role !== Role.SUPERADMIN))) ||
      (await this._organizationRepository.isInviteRejected(
        invite.id,
        invite.orgId
      )) ||
      (await this.inTime(ioRedis.get(this.usedInviteKey(invite.id))))
    ) {
      return false as const;
    }

    const registered = await this.inTime(
      ioRedis.get(inviteRegistrationKey(invite.id))
    );
    if (registered && registered !== user.id) {
      return false as const;
    }

    // an invite sent by email works only for that email
    const email = invite.email ?? '';
    if (
      typeof email !== 'string' ||
      (email && email.toLowerCase() !== user.email?.toLowerCase())
    ) {
      return { state: 'other_email' as const, ...details };
    }

    return { state: 'open' as const, ...details };
  }

  /** Adds the person who accepted the invite; one invite adds one person. */
  async joinByInvite(user: Pick<User, 'id' | 'email'>, invite: TeamInvite) {
    const found = await this.getTeamInvite(user, invite);
    if (!found || found.state !== 'open') {
      return found && { state: found.state };
    }

    const key = this.usedInviteKey(invite.id);
    if (
      !(await this.inTime(
        ioRedis.set(key, '1', 'EX', INVITE_TTL_SECONDS, 'NX')
      ))
    ) {
      // perhaps by the same person, from another tab
      const again = await this.getTeamInvite(user, invite);
      return again && again.state === 'member' && { state: again.state };
    }

    try {
      const added = await this._organizationRepository.addUserToOrg(
        user.id,
        invite.id,
        invite.orgId,
        invite.role
      );
      return (
        !!added && { state: 'joined' as const, id: added.organizationId }
      );
    } catch (err: any) {
      // only a taken place proves that the invite added nobody
      if (err?.code !== 'P2002') {
        throw err;
      }
      await this.inTime(ioRedis.del(key)).catch(() => 0);
      return { state: 'member' as const };
    }
  }

  private usedInviteKey(id: string) {
    return `invite-used:${id}`;
  }

  // the client itself waits for a lost connection forever
  private async inTime<T>(command: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    try {
      return await Promise.race([
        command,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Redis did not answer in time')),
            REDIS_TIMEOUT
          );
        }),
      ]);
    } finally {
      clearTimeout(timer!);
    }
  }

  getOrgById(id: string) {
    return this._organizationRepository.getOrgById(id);
  }

  getOrgByIdWithSubscription(id: string) {
    return this._organizationRepository.getOrgByIdWithSubscription(id);
  }

  getAccountOverview(orgId: string) {
    return this._organizationRepository.getAccountOverview(orgId);
  }

  getOrgByApiKey(api: string) {
    return this._organizationRepository.getOrgByApiKey(api);
  }

  async canUseSuperAdminApi(orgId: string) {
    const [superAdmin, privilegedOther] = await Promise.all([
      this._organizationRepository.getSuperAdminUser(orgId),
      this._organizationRepository.getPrivilegedNonSuperAdminUser(orgId),
    ]);

    return !!superAdmin && !privilegedOther;
  }

  getUserOrg(id: string) {
    return this._organizationRepository.getUserOrg(id);
  }

  getOrgsByUserId(userId: string) {
    return this._organizationRepository.getOrgsByUserId(userId);
  }

  updateApiKey(orgId: string) {
    return this._organizationRepository.updateApiKey(orgId);
  }

  getTeam(orgId: string) {
    return this._organizationRepository.getTeam(orgId);
  }

  async setStreak(organizationId: string, type: 'start' | 'end') {
    return this._organizationRepository.setStreak(organizationId, type);
  }

  async getLastPublishDate(organizationId: string) {
    return this._organizationRepository.getLastPublishDate(organizationId);
  }

  getOrgByCustomerId(customerId: string) {
    return this._organizationRepository.getOrgByCustomerId(customerId);
  }

  async inviteTeamMember(org: Organization, user: User, body: AddTeamMemberDto) {
    const timeLimit = dayjs().add(2, 'day').format('YYYY-MM-DD HH:mm:ss');
    const id = makeSecureId(20);
    const url =
      process.env.FRONTEND_URL +
      `/?org=${AuthService.signPurposeJWT(TEAM_INVITE_PURPOSE, {
        // the form keeps a typed address when the link is only copied
        email: body.sendEmail ? body.email : '',
        role: body.role,
        orgId: org.id,
        timeLimit,
        id,
        invitedBy: user.id,
      })}`;
    if (body.sendEmail) {
      const inviter = user.name
        ? `${user.name} (${user.email})`
        : user.email;
      await this._notificationsService.sendEmail(
        body.email,
        `${user.name || user.email} invited you to join "${org.name}"`,
        `${inviter} has invited you to join the "${org.name}" team.<br /><a href="${url}">Accept the invitation</a> to get started.<br />The link will expire in 2 days.`
      );
    }
    return { url };
  }

  async addTeamMemberByEmail(org: Organization, body: AdminAddTeamMemberDto) {
    const tier =
      // @ts-ignore
      org?.subscription?.subscriptionTier ||
      (!isBillingEnabled() ? 'ULTIMATE' : 'FREE');

    if (!pricing[tier].team_members) {
      throw new HttpException(
        'The organization plan does not include team members',
        400
      );
    }

    const users = await this._organizationRepository.getUsersByEmail(
      body.email
    );
    if (!users.length) {
      throw new HttpException('No Postiz account found for this email', 400);
    }

    if (users.length > 1) {
      throw new HttpException(
        'Multiple accounts exist for this email (different login providers)',
        400
      );
    }

    const [user] = users;

    const userOrgs = await this._organizationRepository.getOrgsByUserId(
      user.id
    );
    if (userOrgs.some((current) => current.id === org.id)) {
      throw new HttpException(
        'User is already a member of this organization',
        400
      );
    }

    const added = await this._organizationRepository.addUserToOrg(
      user.id,
      makeId(5),
      org.id,
      body.role as 'USER' | 'ADMIN'
    );

    if (!added) {
      throw new HttpException(
        'Could not add the user to the organization',
        400
      );
    }

    return { added: true };
  }

  async deleteTeamMember(org: Organization, userId: string) {
    const userOrgs = await this._organizationRepository.getOrgsByUserId(userId);
    const findOrgToDelete = userOrgs.find((orgUser) => orgUser.id === org.id);
    if (!findOrgToDelete) {
      throw new Error('User is not part of this organization');
    }

    // @ts-ignore
    const myRole = org.users[0].role;
    const userRole = findOrgToDelete.users[0].role;
    const myLevel = myRole === 'USER' ? 0 : myRole === 'ADMIN' ? 1 : 2;
    const userLevel = userRole === 'USER' ? 0 : userRole === 'ADMIN' ? 1 : 2;

    if (myLevel < userLevel) {
      throw new Error('You do not have permission to delete this user');
    }

    return this._organizationRepository.deleteTeamMember(org.id, userId);
  }

  disableOrEnableNonSuperAdminUsers(orgId: string, disable: boolean) {
    return this._organizationRepository.disableOrEnableNonSuperAdminUsers(
      orgId,
      disable
    );
  }

  getShortlinkPreference(orgId: string) {
    return this._organizationRepository.getShortlinkPreference(orgId);
  }

  updateShortlinkPreference(orgId: string, shortlink: ShortLinkPreference) {
    return this._organizationRepository.updateShortlinkPreference(
      orgId,
      shortlink
    );
  }
}
