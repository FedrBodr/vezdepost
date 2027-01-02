import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PaymentPlatform,
  PaymentProviderAbstract,
} from '@gitroom/nestjs-libraries/services/payment/payment.provider.interface';
import { PaymentProviderManager } from '@gitroom/nestjs-libraries/services/payment/payment.provider.manager';
import { StripeService } from '@gitroom/nestjs-libraries/services/stripe.service';

const provider = (
  name: string,
  platform: PaymentPlatform,
  missing: string[] = []
) => ({ name, provider: { platform, missingSettings: () => missing } as any });

const stripe = provider('stripe', 'web');
const other = provider('other', 'web');
const store = provider('store', 'mobile');

const manager = (...providers: ReturnType<typeof provider>[]) => {
  const result = new PaymentProviderManager({} as any);
  vi.spyOn(result, 'getProviders').mockReturnValue(providers);
  return result;
};

const use = (values: Record<string, string>) => {
  for (const name of [
    'BILLING_PROVIDER',
    'STRIPE_PUBLISHABLE_KEY',
    'STRIPE_SECRET_KEY',
    'STRIPE_SIGNING_KEY',
  ]) {
    vi.stubEnv(name, values[name] ?? '');
  }
};

beforeEach(() => use({}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('getDefaultProvider', () => {
  it.each([
    ['registered first', [other, stripe]],
    ['registered last', [stripe, other]],
  ])('takes the web provider of the setting, %s', (_order, providers) => {
    use({ BILLING_PROVIDER: 'Other' });
    expect(manager(...providers).getDefaultProvider('web')).toBe(other);
  });

  it('is Stripe without the setting, even when another one is registered first', () => {
    expect(manager(other, stripe).getDefaultProvider('web')).toBe(stripe);
  });

  it.each(['unknown', 'store'])(
    'does not replace %s with another web provider',
    (name) => {
      use({ BILLING_PROVIDER: name });
      expect(() =>
        manager(stripe, other, store).getDefaultProvider('web')
      ).toThrow('No payment provider registered for web');
    }
  );

  it('does not use the setting for the mobile app', () => {
    use({ BILLING_PROVIDER: 'other' });
    expect(manager(other, store).getDefaultProvider('mobile')).toBe(store);
  });
});

describe('checkSettings', () => {
  const check = (...providers: ReturnType<typeof provider>[]) => {
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    manager(...providers).checkSettings();
    return {
      exit: exit.mock.calls,
      error: error.mock.calls.flat().join('\n'),
      warn: warn.mock.calls.flat().join('\n'),
    };
  };
  const noKey = provider('stripe', 'web', ['STRIPE_SIGNING_KEY']);

  it('is silent when billing is off', () => {
    expect(check(noKey)).toEqual({ exit: [], error: '', warn: '' });
  });

  it('is silent when the chosen provider has all its settings', () => {
    use({ BILLING_PROVIDER: 'stripe' });
    expect(check(stripe)).toEqual({ exit: [], error: '', warn: '' });
  });

  it.each(['sk_live_pasted_by_mistake', 'none', 'store'])(
    'stops the process when the setting is %s, which is not a web provider',
    (value) => {
      use({ BILLING_PROVIDER: value });
      const { exit, error } = check(stripe, other, store);
      expect(exit).toEqual([[1]]);
      expect(error).toContain('BILLING_PROVIDER');
      expect(error).toContain('stripe, other');
      expect(error).not.toContain(value);
    }
  );

  it('stops the process when the chosen provider lacks a setting', () => {
    use({ BILLING_PROVIDER: 'stripe' });
    const { exit, error } = check(noKey);
    expect(exit).toEqual([[1]]);
    expect(error).toContain('STRIPE_SIGNING_KEY');
  });

  it('only warns when billing is on by a Stripe key without the setting', () => {
    use({ STRIPE_SECRET_KEY: 'sk_live_value' });
    const { exit, error, warn } = check(other, noKey);
    expect(exit).toEqual([]);
    expect(error).toBe('');
    expect(warn).toContain('STRIPE_SIGNING_KEY');
    expect(warn).not.toContain('sk_live_value');
  });
});

describe('startup', () => {
  it.each(['backend', 'orchestrator'])(
    'of the %s checks the settings before it takes any work',
    (app) => {
      const source = readFileSync(
        join(process.cwd(), 'apps', app, 'src/main.ts'),
        'utf8'
      );
      const check = source.indexOf('.checkSettings()');
      expect(check).toBeGreaterThan(source.indexOf('NestFactory.create('));
      for (const work of ['await startMcp(', 'app.listen(']) {
        if (source.includes(work)) {
          expect(check, work).toBeLessThan(source.indexOf(work));
        }
      }
    }
  );
});

describe('missingSettings', () => {
  const missing = () =>
    StripeService.prototype.missingSettings.call(Object.create(null));
  const all = {
    STRIPE_PUBLISHABLE_KEY: 'pk',
    STRIPE_SECRET_KEY: 'sk',
    STRIPE_SIGNING_KEY: 'whsec',
  };

  it('of Stripe is empty when a payment can become a subscription', () => {
    use(all);
    expect(missing()).toEqual([]);
  });

  it.each(Object.keys(all))('of Stripe names %s', (name) => {
    use({ ...all, [name]: '' });
    expect(missing()).toEqual([name]);
  });

  it('is empty for a provider that does not list any', () => {
    expect(PaymentProviderAbstract.prototype.missingSettings()).toEqual([]);
  });
});
