export const dynamic = 'force-dynamic';
import { Login } from '@gitroom/frontend/components/auth/login';
import { Metadata } from 'next';
import { isGeneralServerSide } from '@gitroom/helpers/utils/is.general.server.side';
import { cookies } from 'next/headers';
import {
  LOGIN_METHOD_COOKIE,
  parseLoginMethod,
} from '@gitroom/helpers/utils/last.login.method';
export const metadata: Metadata = {
  title: `${isGeneralServerSide() ? 'Vezdepost' : 'Gitroom'} Login`,
  description: '',
};
export default async function Auth() {
  const lastMethod = parseLoginMethod(
    (await cookies()).get(LOGIN_METHOD_COOKIE)?.value
  );
  return <Login lastMethod={lastMethod} />;
}
