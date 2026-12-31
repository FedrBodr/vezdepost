'use client';

import { FC } from 'react';
import Link from 'next/link';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { LoginMethod } from '@gitroom/helpers/utils/last.login.method';

type AuthPage = 'login' | 'register';

/**
 * Whether the page offers this way to sign in. Repeats the conditions of the
 * buttons in login.tsx and register.tsx, which differ with single sign-on.
 */
export const isLoginMethodAvailable = (
  method: LoginMethod,
  page: AuthPage,
  {
    isGeneral,
    genericOauth,
    appleClientId,
    neynarClientId,
    billingEnabled,
  }: Pick<
    ReturnType<typeof useVariables>,
    | 'isGeneral'
    | 'genericOauth'
    | 'appleClientId'
    | 'neynarClientId'
    | 'billingEnabled'
  >
) => {
  const services = isGeneral && !(page === 'login' && genericOauth);
  switch (method) {
    case 'LOCAL':
      return true;
    case 'GITHUB':
      return !isGeneral;
    case 'GENERIC':
      return isGeneral && genericOauth;
    case 'GOOGLE':
      return isGeneral && !genericOauth;
    case 'APPLE':
      return services && !!appleClientId;
    case 'FARCASTER':
      return services && !!neynarClientId;
    case 'WALLET':
      return services && billingEnabled;
  }
};

export const LastLoginMethod: FC<{
  method?: LoginMethod;
  page: AuthPage;
  /** Set on the company form: the service that is about to get a new account. */
  newAccountWith?: string;
}> = ({ method, page, newAccountWith }) => {
  const t = useT();
  const variables = useVariables();

  if (
    !method ||
    method === newAccountWith ||
    // the company form has no buttons, its link leads to the sign-in page
    !isLoginMethodAvailable(method, newAccountWith ? 'login' : page, variables)
  ) {
    return null;
  }

  const label = {
    LOCAL: t('auth_method_local', 'Email and password'),
    GITHUB: t('auth_method_github', 'GitHub'),
    GOOGLE: t('auth_method_google', 'Google'),
    APPLE: t('auth_method_apple', 'Apple'),
    FARCASTER: t('auth_method_farcaster', 'Farcaster'),
    WALLET: t('auth_method_wallet', 'Wallet'),
    GENERIC: t('auth_method_generic', 'Single sign-on'),
  }[method];

  const signIn = (
    <Link href="/auth/login" className="underline hover:font-bold">
      {t('sign_in', 'Sign In')}
    </Link>
  );

  if (newAccountWith) {
    return (
      <div
        data-last-login-method={method}
        className="bg-amber-500/10 border border-amber-500/30 rounded-[10px] p-4 mt-[20px] text-amber-400 text-sm"
      >
        <p className="mb-2">
          {t(
            'last_sign_in_new_account',
            'The last sign-in in this browser used another method: {{method}}. If you continue, a new, separate account will be created.',
            { method: label }
          )}
        </p>
        {signIn}
      </div>
    );
  }

  return (
    <div data-last-login-method={method} className="text-[14px] mt-[12px]">
      <span>
        {t('last_sign_in_method', 'Last sign-in in this browser: {{method}}', {
          method: label,
        })}
      </span>
      {page === 'register' && <>&nbsp;&nbsp;{signIn}</>}
    </div>
  );
};
