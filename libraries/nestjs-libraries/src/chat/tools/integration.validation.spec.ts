import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IntegrationManager,
  socialIntegrationList,
} from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationValidationTool } from './integration.validation.tool';

const tool = (enabled: string) => {
  vi.stubEnv('ENABLED_SOCIAL_INTEGRATIONS', enabled);
  return new IntegrationValidationTool(new IntegrationManager()).run() as any;
};
const platforms = (built: any): string =>
  built.inputSchema.shape.platform.description;
const schema = async (built: any, platform: string) =>
  (
    await built.execute({ isPremium: false, platform }, {
      requestContext: new Map([
        ['organization', JSON.stringify({ id: 'org-1' })],
      ]),
    } as any)
  ).output;

afterEach(() => vi.unstubAllEnvs());

describe('IntegrationValidationTool platforms', () => {
  it.each(['', 'telegram,x'])(
    'does not mention an explicit-only provider until it is enabled (%j)',
    async (enabled) => {
      const built = tool(enabled);
      expect(platforms(built)).toBe(
        `platform identifier (${socialIntegrationList
          .filter(({ explicitEnableOnly }) => !explicitEnableOnly)
          .map(({ identifier }) => identifier)
          .join(', ')})`
      );
      expect(platforms(built)).not.toContain('wechat');
      expect(await schema(built, 'wechat')).toEqual({
        rules: '',
        maxLength: 0,
        settings: {},
        tools: [],
      });
      expect((await schema(built, 'linkedin')).maxLength).toBeGreaterThan(0);
    }
  );

  it('describes it once ENABLED_SOCIAL_INTEGRATIONS names it', async () => {
    const built = tool('telegram,wechat');
    expect(platforms(built)).toContain('wechat');
    expect((await schema(built, 'wechat')).maxLength).toBe(19_999);
  });
});
