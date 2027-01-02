import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const readRootFile = (path: string) =>
  readFileSync(join(process.cwd(), path), 'utf8');

describe('production configuration', () => {
  it('keeps request-only X credentials optional and forwards optional values', () => {
    const override = readRootFile('docker-compose.override.yaml');
    const example = readRootFile('.env.example');
    const readme = readRootFile('deploy/README.md');

    expect(override).toContain("X_API_KEY: '${X_API_KEY:-}'");
    expect(override).toContain("X_API_SECRET: '${X_API_SECRET:-}'");
    expect(override).toContain(
      "MOBILE_ROUTE_ENABLED: '${MOBILE_ROUTE_ENABLED:-false}'"
    );
    expect(override).toContain(
      "MAX_ASSISTANT_TOKEN: '${MAX_ASSISTANT_TOKEN:-}'"
    );
    expect(override).toContain(
      "MAX_ASSISTANT_BOT_NAME: '${MAX_ASSISTANT_BOT_NAME:-}'"
    );
    expect(override).toContain(
      "LEGAL_REQUISITES: 'ИП Федоренко Дмитрий Александрович · ИНН 772373964340 · ОГРНИП 326774600702237 · г. Москва · +7 (926) 580-33-41 · Telegram @FedrBodr'"
    );
    expect(example).toContain('LEGAL_REQUISITES=""');
    expect(example).toContain('MAX_ASSISTANT_TOKEN=""');
    expect(example).toContain('MOBILE_ROUTE_ENABLED="false"');
    expect(readme).toContain('https://app.vezdepost.ru/integrations/social/x');
    expect(readme).toContain('OAuth 1.0a');
    expect(readme).toContain('Read and write');
  });

  it('preserves self-host defaults and tracks the exact Vezdepost allowlist', () => {
    const base = readRootFile('docker-compose.yaml');
    const override = readRootFile('docker-compose.override.yaml');
    const example = readRootFile('.env.example');
    const readme = readRootFile('deploy/README.md');
    const productionAllowlist =
      "ENABLED_SOCIAL_INTEGRATIONS: 'telegram,telegram-stories,max,vk,vk-group,linkedin,tumblr,bluesky,wordpress,devto,hashnode,lemmy,nostr,listmonk,discord,mastodon,pinterest,youtube'";

    expect(base).toContain(
      "ENABLED_SOCIAL_INTEGRATIONS: '${ENABLED_SOCIAL_INTEGRATIONS:-}'"
    );
    const configuredValue = override.match(
      /^\s*ENABLED_SOCIAL_INTEGRATIONS: '([^']+)'$/m
    )?.[1];

    expect(override).toContain(productionAllowlist);
    expect(configuredValue).toBe('telegram,telegram-stories,max,vk,vk-group,linkedin,tumblr,bluesky,wordpress,devto,hashnode,lemmy,nostr,listmonk,discord,mastodon,pinterest,youtube');
    expect(configuredValue?.split(',')).not.toContain('x');
    expect(example).toContain('ENABLED_SOCIAL_INTEGRATIONS=""');
    expect(example).toContain(
      'Blank or unset keeps every registered provider connectable.'
    );
    expect(readme).toContain('telegram,telegram-stories,max,vk,vk-group,linkedin,tumblr,bluesky,wordpress,devto,hashnode,lemmy,nostr,listmonk,discord,mastodon,pinterest,youtube');
    expect(readme).toMatch(/X remains\s+request-only/);
    expect(readme).not.toContain('Pinterest remains request-only');
    expect(readme).toContain('rtk docker compose config --quiet');
    expect(readme).toContain(
      'Unknown identifiers are ignored while valid identifiers remain enabled; a configured list containing only unknown identifiers fails closed and allows no new connections.'
    );
    expect(readme).toContain(
      'After changing ENABLED_SOCIAL_INTEGRATIONS, restart or recreate the postiz service/container for the updated environment to take effect.'
    );
  });

  it('requires a key for channel credentials on the hosted server only', () => {
    expect(readRootFile('docker-compose.override.yaml')).toContain(
      "INTEGRATION_SECRETS_KEYS: '${INTEGRATION_SECRETS_KEYS:?set in .env}'"
    );
    // other installations derive the key from JWT_SECRET until they set one
    expect(readRootFile('docker-compose.yaml')).toContain(
      "INTEGRATION_SECRETS_KEYS: '${INTEGRATION_SECRETS_KEYS:-}'"
    );
    expect(readRootFile('.env.example')).toContain(
      'INTEGRATION_SECRETS_KEYS=""'
    );
  });

  it('checks the key before the applications take any work', () => {
    for (const app of ['backend', 'orchestrator']) {
      const main = readRootFile(`apps/${app}/src/main.ts`);
      const check = main.indexOf('await checkIntegrationSecrets()');

      expect(check).toBeGreaterThan(-1);
      expect(check).toBeLessThan(main.indexOf('NestFactory.create('));
    }
  });

  it('requires personal LinkedIn credentials and documents the OAuth setup', () => {
    const override = readRootFile('docker-compose.override.yaml');
    const readme = readRootFile('deploy/README.md');

    expect(override).toContain(
      "LINKEDIN_CLIENT_ID: '${LINKEDIN_CLIENT_ID:?set in .env}'"
    );
    expect(override).toContain(
      "LINKEDIN_CLIENT_SECRET: '${LINKEDIN_CLIENT_SECRET:?set in .env}'"
    );
    expect(readme).toContain('Sign In with LinkedIn using OpenID Connect');
    expect(readme).toContain('Share on LinkedIn');
    expect(readme).toContain(
      'https://app.vezdepost.ru/integrations/social/linkedin'
    );
  });

  it('forwards required Tumblr credentials into every recreated postiz container', () => {
    const override = readRootFile('docker-compose.override.yaml');

    expect(override).toContain(
      "TUMBLR_CLIENT_ID: '${TUMBLR_CLIENT_ID:?set in .env}'"
    );
    expect(override).toContain(
      "TUMBLR_CLIENT_SECRET: '${TUMBLR_CLIENT_SECRET:?set in .env}'"
    );
  });

  it('keeps copies of .env out of git and the image', () => {
    const ignored = (path: string) => {
      try {
        execFileSync('git', ['check-ignore', '-q', '--no-index', path]);
        return true;
      } catch {
        return false;
      }
    };
    const dockerignore = readRootFile('.dockerignore').split('\n');

    expect(ignored('.env')).toBe(true);
    expect(ignored('.env.bak-youtube-orgs')).toBe(true);
    expect(ignored('.env.social-app.Ab12Cd')).toBe(true);
    expect(ignored('.env.example')).toBe(false);
    expect(dockerignore).toContain('.env');
    // the last matching line wins
    expect(dockerignore.indexOf('.env.*')).toBeGreaterThan(-1);
    expect(dockerignore.indexOf('!.env.example')).toBeGreaterThan(
      dockerignore.indexOf('.env.*')
    );
  });

  it('puts the license text into the image', () => {
    const dockerignore = readRootFile('.dockerignore').split('\n');

    expect(readRootFile('LICENSE')).toContain(
      'GNU AFFERO GENERAL PUBLIC LICENSE'
    );
    // the last matching line wins
    expect(dockerignore.indexOf('!/LICENSE')).toBeGreaterThan(
      dockerignore.indexOf('**/LICENSE')
    );
    expect(readRootFile('Dockerfile.vezdepost')).toContain('COPY . /app');
  });

  it('links the app to the source code of the deployed branch', () => {
    const override = readRootFile('docker-compose.override.yaml');

    expect(override).toContain(
      "SOURCE_CODE_URL: '${SOURCE_CODE_URL:-https://github.com/FedrBodr/vezdepost/tree/prod}'"
    );
  });

  it('keeps YouTube closed until an organization is listed', () => {
    const base = readRootFile('docker-compose.yaml');
    const override = readRootFile('docker-compose.override.yaml');
    const example = readRootFile('.env.example');
    const readme = readRootFile('deploy/README.md');

    expect(override).toContain("YOUTUBE_CLIENT_ID: '${YOUTUBE_CLIENT_ID:-}'");
    expect(override).toContain(
      "YOUTUBE_CLIENT_SECRET: '${YOUTUBE_CLIENT_SECRET:-}'"
    );
    expect(override).toContain("YOUTUBE_ORG_IDS: '${YOUTUBE_ORG_IDS:-none}'");
    // other installations stay open
    expect(base).toContain("YOUTUBE_ORG_IDS: ''");
    expect(example).toContain('YOUTUBE_ORG_IDS=""');
    expect(readme).toContain(
      'https://app.vezdepost.ru/integrations/social/youtube'
    );
    expect(readme).toContain('39-configure-social-app.sh youtube');
    expect(readme).toContain('52-configure-youtube-orgs.sh');
  });

  it('leaves the Meta media address off until it is set in .env', () => {
    expect(readRootFile('docker-compose.override.yaml')).toContain(
      "META_MEDIA_ORIGIN: '${META_MEDIA_ORIGIN:-}'"
    );
    expect(readRootFile('.env.example')).toContain('META_MEDIA_ORIGIN=""');
  });

  it('requires Pinterest credentials and documents the Trial OAuth setup', () => {
    const override = readRootFile('docker-compose.override.yaml');
    const readme = readRootFile('deploy/README.md');

    expect(override).toContain(
      "PINTEREST_CLIENT_ID: '${PINTEREST_CLIENT_ID:?set in .env}'"
    );
    expect(override).toContain(
      "PINTEREST_CLIENT_SECRET: '${PINTEREST_CLIENT_SECRET:?set in .env}'"
    );
    expect(readme).toContain(
      'https://app.vezdepost.ru/integrations/social/pinterest'
    );
    expect(readme).toContain('Trial access');
    expect(readme).toContain('19-deploy-pinterest-trial.sh');
  });

  it('loads gated external Caddy sites through the shared edge network', () => {
    const override = readRootFile('docker-compose.override.yaml');
    const caddyfile = readRootFile('deploy/Caddyfile');

    expect(override).toContain('/etc/caddy/sites:/etc/caddy/sites:ro');
    expect(override).toMatch(
      /caddy:[\s\S]*networks:[\s\S]*- postiz-network[\s\S]*- caddy-edge/
    );
    expect(override).toMatch(
      /caddy-edge:[\s\S]*external: true[\s\S]*name: caddy-edge/
    );
    expect(caddyfile).toContain('import /etc/caddy/sites/*.caddy');
    expect(caddyfile).not.toContain('ksy-deals.fedrbodr.com');
  });

  it('keeps a 30-day access log with referrers for both Vezdepost sites', () => {
    const caddyfile = readRootFile('deploy/Caddyfile');
    const override = readRootFile('docker-compose.override.yaml');

    expect(caddyfile).toMatch(
      /\(access_log\) \{[\s\S]*output file \/data\/access-logs\/access\.log[\s\S]*roll_keep_for 720h[\s\S]*format json/
    );
    expect(caddyfile).toMatch(
      /vezdepost\.ru, www\.vezdepost\.ru \{\s*import access_log/
    );
    expect(caddyfile).toMatch(/app\.vezdepost\.ru \{\s*import access_log/);
    expect(override).toContain('caddy-data:/data');
  });

  it('makes browsers revalidate the landing so a deploy shows without a hard refresh', () => {
    const caddyfile = readRootFile('deploy/Caddyfile');

    expect(caddyfile).toMatch(
      /vezdepost\.ru, www\.vezdepost\.ru \{[^}]*header Cache-Control "no-cache"[^}]*root \* \/srv\/landing/
    );
  });

  it('serves UTM-tagged short links on vezdepost.ru from a reloadable directory', () => {
    const caddyfile = readRootFile('deploy/Caddyfile');
    const override = readRootFile('docker-compose.override.yaml');
    const autodeploy = readRootFile('deploy/autodeploy.sh');
    const rules = readRootFile('deploy/links/vezdepost.caddy')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));

    expect(caddyfile).toMatch(
      /vezdepost\.ru, www\.vezdepost\.ru \{[^}]*import \/etc\/caddy\/links\/\*\.caddy/
    );
    expect(override).toContain('./deploy/links:/etc/caddy/links:ro');
    expect(autodeploy).toContain('docker exec caddy caddy reload');

    expect(rules.length).toBeGreaterThan(0);
    const codes = rules.map((rule) => rule.split(' ')[1]);
    expect(new Set(codes).size).toBe(codes.length);
    for (const rule of rules) {
      expect(rule).toMatch(
        /^redir \/go\/[a-z0-9]+(-[a-z0-9]+)* https:\/\/\S+ 302$/
      );
      const url = new URL(rule.split(' ')[2]);
      if (!/(^|\.)(vezdepost\.ru|fedrbodr\.com)$/.test(url.hostname)) continue;
      for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
        expect(url.searchParams.get(key) ?? '').toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      }
    }
  });

  it('installs dependencies from every workspace manifest before copying the source', () => {
    const override = readRootFile('docker-compose.override.yaml');
    const dockerfile = readRootFile('Dockerfile.vezdepost');
    const apps = readdirSync(join(process.cwd(), 'apps')).filter((app) =>
      existsSync(join(process.cwd(), 'apps', app, 'package.json'))
    );

    expect(override).toContain('dockerfile: Dockerfile.vezdepost');
    expect(apps.length).toBeGreaterThan(0);
    const install = dockerfile.indexOf('RUN pnpm install');
    for (const app of apps) {
      const copy = dockerfile.indexOf(`COPY apps/${app}/package.json `);
      expect(copy, `apps/${app}/package.json is not copied`).toBeGreaterThan(-1);
      expect(copy).toBeLessThan(install);
    }
    expect(install).toBeLessThan(dockerfile.indexOf('COPY . /app'));
  });

  it('lists the domains allowed as web callbacks of external apps', () => {
    const override = readRootFile('docker-compose.override.yaml');

    expect(override).toContain(
      "DCR_VERIFIED_DOMAINS: 'claude.ai,claude.com,chatgpt.com,www.cursor.com'"
    );
  });

  it('restricts external apps to the known ones', () => {
    const override = readRootFile('docker-compose.override.yaml');
    const example = readRootFile('.env.example');

    expect(override).toContain("OAUTH_RESTRICT_APPS: 'true'");
    expect(override).toContain("DCR_VERIFIED_SCHEMES: 'cursor'");
    expect(override).toContain("OAUTH_TRUSTED_CLIENT_IDS: ''");
    for (const name of [
      'OAUTH_RESTRICT_APPS',
      'DCR_VERIFIED_SCHEMES',
      'OAUTH_TRUSTED_CLIENT_IDS',
    ]) {
      expect(example, `${name} is not described`).toContain(`# ${name}=`);
    }
  });
});
