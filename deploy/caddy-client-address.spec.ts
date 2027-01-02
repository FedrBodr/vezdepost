import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The app tells its clients apart by X-Forwarded-For, so only Caddy may write it.
// Runs the real Caddy with deploy/Caddyfile, the image is the one of
// docker-compose.override.yaml:
// CADDY_TEST_IMAGE=caddy:2 pnpm exec vitest run caddy-client-address
const image = process.env.CADDY_TEST_IMAGE;

describe.skipIf(!image)('the address of a client behind Caddy', () => {
  const docker = (...args: string[]) =>
    execFileSync('docker', args, { encoding: 'utf8' }).trim();
  let directory: string;
  let container: string;
  let port: string;
  const ask = (headers: Record<string, string>) =>
    new Promise<string>((done, fail) => {
      request(
        { port, headers: { Host: 'app.localhost', ...headers }, agent: false },
        async (response) => {
          let body = '';
          for await (const chunk of response) body += chunk;
          done(body);
        }
      )
        .on('error', fail)
        .end();
    });

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'vezdepost-caddy-'));
    mkdirSync(join(directory, 'sites'));
    mkdirSync(join(directory, 'links'));
    const config = readFileSync(join(__dirname, 'Caddyfile'), 'utf8')
      .replace(/^app\.vezdepost\.ru \{/m, 'http://app.localhost {')
      .replace(
        /^vezdepost\.ru, www\.vezdepost\.ru \{/m,
        'http://landing.localhost {'
      )
      .replace('postiz:5000', '127.0.0.1:8082');
    writeFileSync(join(directory, 'Caddyfile'), config);
    // stands for the app and answers with what it was told
    writeFileSync(
      join(directory, 'sites/echo.caddy'),
      ':8082 {\n\trespond "{header.X-Forwarded-For}"\n}\n'
    );
    container = docker(
      ...['run', '-d', '--rm', '-p', '127.0.0.1::80'],
      ...['-v', `${directory}/Caddyfile:/etc/caddy/Caddyfile:ro`],
      ...['-v', `${directory}/sites:/etc/caddy/sites:ro`],
      ...['-v', `${directory}/links:/etc/caddy/links:ro`, image!]
    );
    port = docker('port', container, '80').split(':').pop()!;
    await vi.waitFor(() => ask({}), { timeout: 20_000, interval: 200 });
  }, 60_000);
  afterAll(() => {
    if (container) docker('rm', '-f', container);
    rmSync(directory, { recursive: true, force: true });
  });

  it('comes from the connection, not from the client', async () => {
    const real = await ask({});
    expect(real).toMatch(/^[\d.]+$/);
    await expect(
      ask({ 'X-Forwarded-For': '203.0.113.9, 203.0.113.10' })
    ).resolves.toBe(real);
  });
});
