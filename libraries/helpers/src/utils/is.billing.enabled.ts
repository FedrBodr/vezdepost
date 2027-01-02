// Server side only: the browser has no such variables, components read
// billingEnabled from useVariables().

// The name chosen by the setting; PaymentProviderManager turns it into a provider
export const billingProviderName = () => {
  return process.env.BILLING_PROVIDER?.trim().toLowerCase() || undefined;
};

// One Stripe key is enough: a half-configured installation must not open
// what the plan closes
export const isBillingEnabled = () => {
  return (
    !!billingProviderName() ||
    !!process.env.STRIPE_PUBLISHABLE_KEY ||
    !!process.env.STRIPE_SECRET_KEY
  );
};
