import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { UsersRepository } from '@gitroom/nestjs-libraries/database/prisma/users/users.repository';
import { Provider, Role } from '@prisma/client';
import { UserDetailDto } from '@gitroom/nestjs-libraries/dtos/users/user.details.dto';
import { DeleteAccountDto } from '@gitroom/nestjs-libraries/dtos/users/delete-account.dto';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { EmailNotificationsDto } from '@gitroom/nestjs-libraries/dtos/users/email-notifications.dto';
import { OrganizationRepository } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.repository';
import { resolveUserCalendarZone } from '@gitroom/nestjs-libraries/database/prisma/users/user-timezone';
import type { UserCalendarZone } from '@gitroom/nestjs-libraries/database/prisma/users/user-timezone';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import { OAuthRepository } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.repository';
import { TelegramAssistantLinkRepository } from '@gitroom/nestjs-libraries/database/prisma/telegram-assistant/telegram.assistant.link.repository';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';

@Injectable()
export class UsersService {
  constructor(
    private _usersRepository: UsersRepository,
    private _organizationRepository: OrganizationRepository,
    private _integrationRepository: IntegrationRepository,
    private _notificationService: NotificationService,
    private _oauthRepository: OAuthRepository,
    private _telegramAssistantLinkRepository: TelegramAssistantLinkRepository
  ) {}

  private readonly _logger = new Logger(UsersService.name);

  getUserByEmail(email: string) {
    return this._usersRepository.getUserByEmail(email);
  }

  getUserById(id: string) {
    return this._usersRepository.getUserById(id);
  }

  /**
   * The person a session belongs to, or null when it is not valid any more: it
   * expired, the account is gone, or the sign-in details changed since.
   */
  async getUserBySession(token: string) {
    let session: ReturnType<typeof AuthService.verifySessionJWT>;
    try {
      session = AuthService.verifySessionJWT(token);
    } catch {
      return null;
    }

    const user = await this._usersRepository.getUserById(session.id);
    if (!user?.activated) {
      return null;
    }

    const changedAt = user.sessionsValidAfter?.toISOString();
    return !changedAt || session.sessionsValidAfter === changedAt ? user : null;
  }

  getUserWithActiveSubscriptionByEmail(email: string, excludeUserId: string) {
    return this._usersRepository.getUserWithActiveSubscriptionByEmail(
      email,
      excludeUserId
    );
  }

  getImpersonateUser(name: string) {
    return this._organizationRepository.getImpersonateUser(name);
  }

  getUserByProvider(providerId: string, provider: Provider) {
    return this._usersRepository.getUserByProvider(providerId, provider);
  }

  async switchUser(
    currentUserId: string,
    targetUserId: string,
    adminId: string
  ) {
    const { kept, switched } =
      await this._usersRepository.switchUserCredentials(
        currentUserId,
        targetUserId
      );

    this._logger.log(
      `User login switch performed by admin ${adminId}: account ${
        kept.id
      } login ${switched.email} -> ${kept.email}; account ${
        switched.id
      } login ${kept.email} -> ${switched.email}`
    );

    // the swap is already committed; a notification failure must not fail it
    if (this._notificationService.hasEmailProvider()) {
      await Promise.all(
        [kept, switched].map((account) =>
          this._notificationService
            .sendEmail(
              account.email,
              'Your Postiz login was changed',
              `An administrator changed the login for your Postiz account. ` +
                `You can now sign in using ${account.email}. ` +
                `Your subscription and plan were not changed by this switch — ` +
                `if you intended to cancel a subscription, please do that ` +
                `separately from your billing settings.`
            )
            .catch((err) =>
              this._logger.error(`Failed to notify ${account.email}`, err)
            )
        )
      );
    }

    return { kept, switched };
  }

  async getOrgsToDeleteForAccount(userId: string) {
    const orgs = await this._organizationRepository.getOrgsByUserId(userId);
    const ownedOrgs = orgs.filter(
      (org) => org.users[0].role === Role.SUPERADMIN
    );

    for (const org of ownedOrgs) {
      const team = await this._organizationRepository.getTeam(org.id);
      if (
        team?.users?.some(
          (member) => member.user.id !== userId && !member.disabled
        )
      ) {
        throw new HttpException(
          'Please remove your team members before deleting your account',
          400
        );
      }
    }

    return ownedOrgs;
  }

  async confirmAccountDeletion(userId: string, body: DeleteAccountDto) {
    const user = await this._usersRepository.getUserById(userId);
    const confirmed = !user
      ? false
      : user.password
      ? !!body?.password &&
        AuthService.comparePassword(body.password, user.password)
      : !!body?.email &&
        body.email.trim().toLowerCase() === user.email.toLowerCase();

    if (!confirmed) {
      throw new HttpException(
        user?.password
          ? 'Wrong password, the account was not deleted'
          : 'The email does not match, the account was not deleted',
        400
      );
    }
  }

  async deleteAccount(userId: string) {
    const deletedOrgs = await this.getOrgsToDeleteForAccount(userId);
    // before any organization is marked deleted: without one the person can not
    // sign in to try again
    await this._oauthRepository.revokeAllForUser(userId);
    await this._telegramAssistantLinkRepository.deleteByUserId(userId);
    const orgs = await this._organizationRepository.getOrgsByUserId(userId);

    for (const org of orgs) {
      if (org.users[0].role === Role.SUPERADMIN) {
        await this._integrationRepository.deleteIntegrationsForAccount(org.id);
        // before the organization is marked deleted: a repeated attempt no
        // longer finds it
        await this.revokeOrganizationAccess(org.id);
        await this._organizationRepository.deleteOrganization(org.id);
      } else {
        await this._organizationRepository.deleteTeamMember(org.id, userId);
      }
    }

    await this._usersRepository.deleteAccount(userId);

    this._logger.log(
      `Account ${userId} deleted, organizations removed: ${deletedOrgs
        .map((org) => org.id)
        .join(', ')}`
    );

    return { deletedOrgs };
  }

  private async revokeOrganizationAccess(orgId: string) {
    const app = await this._oauthRepository.getAppByOrgId(orgId);
    if (app) {
      await this._oauthRepository.revokeAllForApp(app.id);
      await this._oauthRepository.deleteApp(orgId);
    }
    await this._oauthRepository.revokeAllForOrganization(orgId);
    await this._telegramAssistantLinkRepository.deleteByOrganizationId(orgId);
  }

  activateUser(id: string) {
    return this._usersRepository.activateUser(id);
  }

  updatePassword(id: string, password: string, changedAt: Date | null) {
    return this._usersRepository.updatePassword(id, password, changedAt);
  }

  updateTimezone(userId: string, timezoneName: string) {
    if (!timezoneName) {
      throw new BadRequestException('Invalid time zone');
    }

    let zone: UserCalendarZone;
    try {
      zone = resolveUserCalendarZone(timezoneName, 0);
    } catch {
      throw new BadRequestException('Invalid time zone');
    }

    if (zone.kind !== 'iana') {
      throw new BadRequestException('Invalid time zone');
    }

    return this._usersRepository.updateTimezone(userId, zone.name);
  }

  getEnabledOrganizationUsers(organizationId: string) {
    return this._usersRepository.getEnabledOrganizationUsers(organizationId);
  }

  getEnabledReminderOrganizations(userId: string) {
    return this._usersRepository.getEnabledReminderOrganizations(userId);
  }

  getStreakReminderUser(organizationId: string, userId: string) {
    return this._usersRepository.getStreakReminderUser(organizationId, userId);
  }

  getPersonal(userId: string) {
    return this._usersRepository.getPersonal(userId);
  }

  changePersonal(userId: string, body: UserDetailDto) {
    return this._usersRepository.changePersonal(userId, body);
  }

  getEmailNotifications(userId: string) {
    return this._usersRepository.getEmailNotifications(userId);
  }

  updateEmailNotifications(userId: string, body: EmailNotificationsDto) {
    return this._usersRepository.updateEmailNotifications(userId, body);
  }
}
