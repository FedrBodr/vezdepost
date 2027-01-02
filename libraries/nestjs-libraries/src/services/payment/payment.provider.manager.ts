import { HttpException, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  PaymentPlatform,
  PaymentProviderAbstract,
} from '@gitroom/nestjs-libraries/services/payment/payment.provider.interface';

import { STRIPE_PROVIDER } from '@gitroom/nestjs-libraries/services/payment/payment.providers';
import {
  billingProviderName,
  isBillingEnabled,
} from '@gitroom/helpers/utils/is.billing.enabled';

@Injectable()
export class PaymentProviderManager {
  constructor(private _moduleRef: ModuleRef) {}

  private metadata(): { target: any; provider: string }[] {
    return (
      Reflect.getMetadata('payment-provider', PaymentProviderAbstract) || []
    );
  }

  getProvider(provider: string): PaymentProviderAbstract {
    const found = this.metadata().find((m) => m.provider === provider);

    if (!found) {
      throw new HttpException(`Payment provider ${provider} not found`, 400);
    }

    return this._moduleRef.get(found.target, { strict: false });
  }

  getProviders(): { name: string; provider: PaymentProviderAbstract }[] {
    return this.metadata().map((m) => ({
      name: m.provider,
      provider: this._moduleRef.get(m.target, { strict: false }),
    }));
  }

  // The provider new subscriptions use: on the web the one of BILLING_PROVIDER
  // (Stripe when it is not set), in the mobile app the only registered one
  getDefaultProvider(platform: PaymentPlatform) {
    const name =
      platform === 'web' ? billingProviderName() || STRIPE_PROVIDER : undefined;
    const found = this.getProviders().find(
      (p) => p.provider.platform === platform && (!name || p.name === name)
    );

    if (!found) {
      throw new Error(`No payment provider registered for ${platform}`);
    }

    return found;
  }

  // Runs at startup, before any post is taken. With a broken BILLING_PROVIDER
  // billing would be on and nobody could subscribe, so every post would fail
  // while the app looks healthy: do not start. Names only, never the values.
  checkSettings() {
    if (!isBillingEnabled()) {
      return;
    }

    const name = billingProviderName();
    const web = this.getProviders().filter(
      (p) => p.provider.platform === 'web'
    );
    const found = web.find((p) => p.name === (name || STRIPE_PROVIDER));
    const missing = found?.provider.missingSettings() || [];
    if (found && !missing.length) {
      return;
    }

    const problem = found
      ? `Billing is on, but these settings are empty: ${missing.join(', ')}`
      : `BILLING_PROVIDER is not one of: ${web.map((p) => p.name).join(', ')}`;

    // Stripe keys without BILLING_PROVIDER: installations that run today
    if (!name) {
      console.warn(problem);
      return;
    }

    console.error(`${problem}. Not starting.`);
    process.exit(1);
  }
}
