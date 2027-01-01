import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';

/** Networks the organization may not connect show "Request", like the ones closed for everybody. */
export const withOrgAvailability = <
  T extends { identifier: string; canConnect?: boolean }
>(
  item: T,
  unavailable: unknown
): T =>
  Array.isArray(unavailable) && unavailable.includes(item.identifier)
    ? { ...item, canConnect: false }
    : item;

export const useIntegrationsAvailability = () => {
  const fetch = useFetch();
  return useSWR<{ unavailable: string[] }>(
    'integrations-availability',
    async () => (await fetch('/integrations/availability')).json()
  );
};
