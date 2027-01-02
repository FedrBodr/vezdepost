import 'reflect-metadata';

import { Injectable } from '@nestjs/common';
import { XProvider } from '@gitroom/nestjs-libraries/integrations/social/x.provider';
import { SocialProvider } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { LinkedinProvider } from '@gitroom/nestjs-libraries/integrations/social/linkedin.provider';
import { RedditProvider } from '@gitroom/nestjs-libraries/integrations/social/reddit.provider';
import { DevToProvider } from '@gitroom/nestjs-libraries/integrations/social/dev.to.provider';
import { HashnodeProvider } from '@gitroom/nestjs-libraries/integrations/social/hashnode.provider';
import { MediumProvider } from '@gitroom/nestjs-libraries/integrations/social/medium.provider';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
import { YoutubeProvider } from '@gitroom/nestjs-libraries/integrations/social/youtube.provider';
import { TiktokProvider } from '@gitroom/nestjs-libraries/integrations/social/tiktok.provider';
import { TiktokBusinessProvider } from '@gitroom/nestjs-libraries/integrations/social/tiktok.business.provider';
import { PinterestProvider } from '@gitroom/nestjs-libraries/integrations/social/pinterest.provider';
import { DribbbleProvider } from '@gitroom/nestjs-libraries/integrations/social/dribbble.provider';
import { LinkedinPageProvider } from '@gitroom/nestjs-libraries/integrations/social/linkedin.page.provider';
import { ThreadsProvider } from '@gitroom/nestjs-libraries/integrations/social/threads.provider';
import { DiscordProvider } from '@gitroom/nestjs-libraries/integrations/social/discord.provider';
import { SlackProvider } from '@gitroom/nestjs-libraries/integrations/social/slack.provider';
import { MastodonProvider } from '@gitroom/nestjs-libraries/integrations/social/mastodon.provider';
import { BlueskyProvider } from '@gitroom/nestjs-libraries/integrations/social/bluesky.provider';
import { LemmyProvider } from '@gitroom/nestjs-libraries/integrations/social/lemmy.provider';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';
import { FarcasterProvider } from '@gitroom/nestjs-libraries/integrations/social/farcaster.provider';
import { TelegramProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.provider';
import { TelegramStoriesProvider } from '@gitroom/nestjs-libraries/integrations/social/telegram.stories.provider';
import { MaxProvider } from '@gitroom/nestjs-libraries/integrations/social/max.provider';
import { NostrProvider } from '@gitroom/nestjs-libraries/integrations/social/nostr.provider';
import { VkProvider } from '@gitroom/nestjs-libraries/integrations/social/vk.provider';
import { VkGroupProvider } from '@gitroom/nestjs-libraries/integrations/social/vk.group.provider';
import { WechatProvider } from '@gitroom/nestjs-libraries/integrations/social/wechat.provider';
import { WordpressProvider } from '@gitroom/nestjs-libraries/integrations/social/wordpress.provider';
import { ListmonkProvider } from '@gitroom/nestjs-libraries/integrations/social/listmonk.provider';
import { GmbProvider } from '@gitroom/nestjs-libraries/integrations/social/gmb.provider';
import { KickProvider } from '@gitroom/nestjs-libraries/integrations/social/kick.provider';
import { TwitchProvider } from '@gitroom/nestjs-libraries/integrations/social/twitch.provider';
import { SocialAbstract } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { MoltbookProvider } from '@gitroom/nestjs-libraries/integrations/social/moltbook.provider';
import { SkoolProvider } from '@gitroom/nestjs-libraries/integrations/social/skool.provider';
import { WhopProvider } from '@gitroom/nestjs-libraries/integrations/social/whop.provider';
import { MeweProvider } from '@gitroom/nestjs-libraries/integrations/social/mewe.provider';
import { TumblrProvider } from '@gitroom/nestjs-libraries/integrations/social/tumblr.provider';
import { resolvePlatformCapabilityV2 } from '@gitroom/helpers/utils/platform.capability.resolver';
import type {
  CapabilityResolutionContext,
  ResolvedPlatformCapabilityV2,
} from '@gitroom/helpers/utils/platform.capability.types';
import type { Integration } from '@prisma/client';
import {
  AuthService,
  SecretUnreadableError,
} from '@gitroom/helpers/auth/auth.service';
import { parseEnabledSocialIntegrations } from '@gitroom/nestjs-libraries/integrations/enabled.social.integrations';

export const socialIntegrationList: Array<SocialAbstract & SocialProvider> = [
  new XProvider(),
  new LinkedinProvider(),
  new LinkedinPageProvider(),
  new RedditProvider(),
  new InstagramProvider(),
  new InstagramStandaloneProvider(),
  new FacebookProvider(),
  new ThreadsProvider(),
  new YoutubeProvider(),
  new GmbProvider(),
  new TiktokProvider(),
  new TiktokBusinessProvider(),
  new PinterestProvider(),
  new DribbbleProvider(),
  new DiscordProvider(),
  new SlackProvider(),
  new KickProvider(),
  new TwitchProvider(),
  new MastodonProvider(),
  new BlueskyProvider(),
  new LemmyProvider(),
  new FarcasterProvider(),
  new TelegramProvider(),
  new TelegramStoriesProvider(),
  new MaxProvider(),
  new NostrProvider(),
  new VkProvider(),
  new VkGroupProvider(),
  new MediumProvider(),
  new DevToProvider(),
  new HashnodeProvider(),
  new WordpressProvider(),
  new ListmonkProvider(),
  new MoltbookProvider(),
  new WhopProvider(),
  new SkoolProvider(),
  new MeweProvider(),
  new TumblrProvider(),
  new WechatProvider(),
  // new MastodonCustomProvider(),
];

@Injectable()
export class IntegrationManager {
  private readonly socialIntegrationAllowlist = parseEnabledSocialIntegrations(
    process.env.ENABLED_SOCIAL_INTEGRATIONS,
    socialIntegrationList.map(({ identifier }) => identifier),
    socialIntegrationList
      .filter(({ explicitEnableOnly }) => explicitEnableOnly)
      .map(({ identifier }) => identifier)
  );

  constructor() {
    if (this.socialIntegrationAllowlist.unknown.length) {
      console.warn(
        `[integrations] Ignoring unknown ENABLED_SOCIAL_INTEGRATIONS identifiers: ${this.socialIntegrationAllowlist.unknown.join(
          ', '
        )}`
      );
    }
  }

  // Both are env-driven so cloud and self-hosted instances can differ:
  // HIDDEN_PROVIDERS ("tiktok,x") hides providers from the add-channel screen,
  // MIGRATE_PROVIDERS ("tiktok:tiktok-business") routes a reconnect of the old
  // provider through the new provider's OAuth and migrates the channel in
  // place, keeping its id, scheduled posts and settings.
  isHiddenProvider(identifier: string) {
    return (process.env.HIDDEN_PROVIDERS || '')
      .split(',')
      .map((p) => p.trim())
      .includes(identifier);
  }

  // Note: a target provider that implements `reConnect` is not supported - the
  // connect callback would run reConnect with the old app-scoped id before the
  // migration is attempted.
  getMigrationTarget(identifier: string): string | undefined {
    const [, target] =
      (process.env.MIGRATE_PROVIDERS || '')
        .split(',')
        .map((p) => p.trim().split(':'))
        .find(([from, to]) => from === identifier && !!to) || [];

    return target &&
      target !== identifier &&
      this.getAllowedSocialsIntegrations().includes(target)
      ? target
      : undefined;
  }

  // Reverse lookup of MIGRATE_PROVIDERS: the providers whose channels a fresh
  // connect of `identifier` should adopt instead of creating a duplicate.
  getMigrationSources(identifier: string): string[] {
    return (process.env.MIGRATE_PROVIDERS || '')
      .split(',')
      .map((p) => p.trim().split(':'))
      .filter(
        ([from, to]) =>
          to === identifier &&
          !!from &&
          from !== identifier &&
          this.getAllowedSocialsIntegrations().includes(from)
      )
      .map(([from]) => from);
  }

  // Everything registered except `explicitEnableOnly` providers that
  // ENABLED_SOCIAL_INTEGRATIONS does not name.
  getAnnouncedSocialIntegrations() {
    return socialIntegrationList.filter(
      (p) =>
        !p.explicitEnableOnly || this.isSocialIntegrationAllowed(p.identifier)
    );
  }

  async getAllIntegrations() {
    return {
      social: await Promise.all(
        this.getAnnouncedSocialIntegrations()
          .filter((p) => !this.isHiddenProvider(p.identifier))
          .map(async (p) => ({
            name: p.name,
            identifier: p.identifier,
            canConnect: this.isSocialIntegrationAllowed(p.identifier),
            toolTip: p.toolTip,
            editor: p.editor,
            capabilitiesV2: await this.resolveCapabilitiesV2({
              providerName: p.identifier,
              settings: {},
              media: [],
            }),
            isExternal: !!p.externalUrl,
            isWeb3: !!p.isWeb3,
            isChromeExtension: !!p.isChromeExtension,
            ...(p.extensionCookies
              ? { extensionCookies: p.extensionCookies }
              : {}),
            ...(p.customFields ? { customFields: await p.customFields() } : {}),
            ...(p.customFieldsInstructions
              ? { customFieldsInstructions: p.customFieldsInstructions }
              : {}),
          }))
      ),
      article: [] as any[],
    };
  }

  getAllTools(): {
    [key: string]: {
      description: string;
      dataSchema: any;
      methodName: string;
    }[];
  } {
    return socialIntegrationList.reduce(
      (all, current) => ({
        ...all,
        [current.identifier]:
          Reflect.getMetadata('custom:tool', current.constructor.prototype) ||
          [],
      }),
      {}
    );
  }

  getAllRulesDescription(): {
    [key: string]: string;
  } {
    return socialIntegrationList.reduce(
      (all, current) => ({
        ...all,
        [current.identifier]:
          Reflect.getMetadata(
            'custom:rules:description',
            current.constructor
          ) || '',
      }),
      {}
    );
  }

  getAllPlugs() {
    return socialIntegrationList
      .map((p) => {
        return {
          name: p.name,
          identifier: p.identifier,
          plugs: (
            Reflect.getMetadata('custom:plug', p.constructor.prototype) || []
          )
            .filter((f: any) => !f.disabled)
            .map((p: any) => ({
              ...p,
              fields: p.fields.map((c: any) => ({
                ...c,
                validation: c?.validation?.toString(),
              })),
            })),
        };
      })
      .filter((f) => f.plugs.length);
  }

  getInternalPlugs(providerName: string) {
    const p = socialIntegrationList.find((p) => p.identifier === providerName)!;
    return {
      internalPlugs:
        (
          Reflect.getMetadata(
            'custom:internal_plug',
            p.constructor.prototype
          ) || []
        ).filter((f: any) => !f.disabled) || [],
    };
  }

  getAllowedSocialsIntegrations() {
    return [...this.socialIntegrationAllowlist.allowed];
  }

  isSocialIntegrationAllowed(identifier: string) {
    return this.socialIntegrationAllowlist.allowed.includes(identifier);
  }

  /** Global allowlist plus the provider's own per-organization rule for new connections. */
  isSocialIntegrationAllowedForOrg(identifier: string, orgId: string) {
    if (!this.isSocialIntegrationAllowed(identifier)) {
      return false;
    }
    return (
      this.getSocialIntegration(identifier).isAvailableForOrg?.(orgId) ?? true
    );
  }

  getUnavailableSocialIntegrations(orgId: string) {
    return socialIntegrationList
      .map(({ identifier }) => identifier)
      .filter(
        (identifier) => !this.isSocialIntegrationAllowedForOrg(identifier, orgId)
      );
  }

  async resolveCapabilitiesV2({
    providerName,
    settings,
    media,
    integration,
  }: {
    providerName: string;
    settings: unknown;
    media: CapabilityResolutionContext['media'];
    integration?: Integration;
  }): Promise<ResolvedPlatformCapabilityV2> {
    const provider = this.getSocialIntegration(providerName);
    let additionalSettings: unknown = undefined;
    if (integration) {
      try {
        additionalSettings = JSON.parse(integration.additionalSettings || '[]');
      } catch {
        additionalSettings = [];
      }
    }
    const opened =
      integration && provider.fetchCapabilityRuntime
        ? this.openForCapabilities(integration)
        : undefined;
    const runtimeOverlay = opened
      ? await provider.fetchCapabilityRuntime!(
          opened,
          (settings ?? {}) as Readonly<Record<string, unknown>>
        )
      : undefined;

    return resolvePlatformCapabilityV2({
      identifier: providerName,
      settings: (settings ?? {}) as Readonly<Record<string, unknown>>,
      media,
      ...(runtimeOverlay ? { runtimeOverlay } : {}),
      adapter: {
        editor: provider.editor,
        maximum: provider.maxLength(additionalSettings),
        stripRawUrls: !!provider.stripLinks?.(),
        ...(provider.capabilityMeasurement
          ? { measurement: provider.capabilityMeasurement }
          : {}),
      },
    });
  }

  // The channel list asks for every channel at once: one that cannot be read
  // keeps the default limits instead of failing the whole list
  private openForCapabilities(integration: Integration) {
    try {
      return AuthService.openIntegration(integration);
    } catch (err) {
      if (err instanceof SecretUnreadableError) {
        return undefined;
      }
      throw err;
    }
  }

  getSocialIntegration(integration: string): SocialProvider {
    return socialIntegrationList.find((i) => i.identifier === integration)!;
  }
}
