import { internalFetch } from '@gitroom/helpers/utils/internal.fetch';
export const dynamic = 'force-dynamic';
import { Register } from '@gitroom/frontend/components/auth/register';
import { Metadata } from 'next';
import { cookies } from 'next/headers';
import { isGeneralServerSide } from '@gitroom/helpers/utils/is.general.server.side';
import Link from 'next/link';
import { getT } from '@gitroom/react/translation/get.translation.service.backend';
import { cookies } from 'next/headers';
import {
  LOGIN_METHOD_COOKIE,
  parseLoginMethod,
} from '@gitroom/helpers/utils/last.login.method';
import { LoginWithOidc } from '@gitroom/frontend/components/auth/login.with.oidc';
export const metadata: Metadata = {
  title: `${isGeneralServerSide() ? 'Vezdepost' : 'Gitroom'} Register`,
  description: '',
};
export default async function Auth(params: {searchParams: Promise<{provider: string}>}) {
  const t = await getT();
  if (process.env.DISABLE_REGISTRATION === 'true') {
    // a team invite opens registration where it is closed
    const invite = (await cookies()).get('org')?.value;
    const canRegister = (
      await (
        await internalFetch(
          '/auth/can-register',
          invite ? { headers: { cookie: `org=${invite}` } } : {}
        )
      ).json()
    ).register;
    if (!canRegister && !(await params?.searchParams)?.provider) {
      return (
        <>
          <LoginWithOidc />
          <div className="text-center">
            {t('registration_is_disabled', 'Registration is disabled')}
            <br />
            <Link className="underline hover:font-bold" href="/auth/login">
              {t('login_instead', 'Login instead')}
            </Link>
          </div>
        </>
      );
    }
  }
  const lastMethod = parseLoginMethod(
    (await cookies()).get(LOGIN_METHOD_COOKIE)?.value
  );
  return <Register lastMethod={lastMethod} />;
}
