import { AuthService as AuthChecker } from '@gitroom/helpers/auth/auth.service';

const PURPOSE = 'onboarding_unsubscribe';

/**
 * Never expires: an unsubscribe link in an old email must keep working.
 * Signed with its own key, so it is useless anywhere but the unsubscribe page.
 */
export const signOnboardingUnsubscribeToken = (userId: string) =>
  AuthChecker.signPurposeJWT(PURPOSE, { id: userId });

const readToken = (token: string) => {
  try {
    return AuthChecker.verifyPurposeJWT<{ id?: unknown }>(PURPOSE, token);
  } catch {
    // links already sent were signed with JWT_SECRET itself; they still
    // unsubscribe, while the session check no longer accepts them
    return AuthChecker.verifyJWT(token) as { id?: unknown; purpose?: unknown };
  }
};

/** The user id of a valid unsubscribe token, or null for anything else. */
export const verifyOnboardingUnsubscribeToken = (token?: string) => {
  if (!token) {
    return null;
  }
  try {
    const payload = readToken(token);
    return payload?.purpose === PURPOSE && typeof payload.id === 'string'
      ? payload.id
      : null;
  } catch {
    return null;
  }
};

export const onboardingUnsubscribeUrl = (userId: string) =>
  `${
    process.env.NEXT_PUBLIC_BACKEND_URL
  }/public/onboarding/unsubscribe?token=${encodeURIComponent(
    signOnboardingUnsubscribeToken(userId)
  )}`;
