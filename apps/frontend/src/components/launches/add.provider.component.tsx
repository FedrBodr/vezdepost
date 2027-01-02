'use client';

import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import React, { FC, useCallback, useMemo } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Input } from '@gitroom/react/form/input';
import { FieldValues, FormProvider, useForm } from 'react-hook-form';
import { Button } from '@gitroom/react/form/button';
import { classValidatorResolver } from '@hookform/resolvers/class-validator';
import { ApiKeyDto } from '@gitroom/nestjs-libraries/dtos/integrations/api.key.dto';
import { useRouter } from 'next/navigation';
import { TopTitle } from '@gitroom/frontend/components/launches/helpers/top.title.component';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { object, string } from 'yup';
import { yupResolver } from '@hookform/resolvers/yup';
import { web3List } from '@gitroom/frontend/components/launches/web3/web3.list';
import {
  isStoriesProviderVisible,
  TELEGRAM_STORIES_PROVIDER,
  useTelegramStoriesAvailability,
} from '@gitroom/frontend/components/launches/use.telegram.stories.availability';
import {
  useIntegrationsAvailability,
  withOrgAvailability,
} from '@gitroom/frontend/components/launches/use.integrations.availability';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import clsx from 'clsx';
import copy from 'copy-to-clipboard';
import { capitalize } from 'lodash';
import {
  CustomFieldsInstructions,
  CustomFieldsInstructionsData,
} from '@gitroom/frontend/components/launches/custom-fields-instructions';
import {
  type ConnectionType,
  useChannelConnectAnalytics,
} from '@gitroom/frontend/components/launches/channel-connect.analytics';
import { ChannelSupportLink } from '@gitroom/frontend/components/launches/channel-support-link';
import type { CustomFieldDefinition } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { ChannelPickerCard } from './channel-picker-card';
const resolver = classValidatorResolver(ApiKeyDto);

export const getConnectionType = ({
  isWeb3,
  isChromeExtension,
  isExternal,
  customFields,
}: {
  isWeb3?: boolean;
  isChromeExtension?: boolean;
  isExternal?: boolean;
  customFields?: unknown[];
}): ConnectionType => {
  if (isWeb3) return 'web3';
  if (isChromeExtension) return 'browser_extension';
  if (isExternal) return 'external';
  if (customFields) return 'custom_fields';
  return 'oauth';
};

export const isUsableStartUrl = (url: unknown): url is string =>
  typeof url === 'string' && url.trim().length > 0;

export const VK_GROUP_SAFE_CONNECTION_MESSAGES = new Set([
  'Enter a valid VK community link or short name.',
  'The VK community token is invalid.',
  'This token belongs to a different VK community.',
  'The VK community key must allow community management, community wall, and photographs access. Recreate the key and reconnect VK Group.',
]);

const getSafeCustomFieldConnectionFailureMessage = (
  identifier: string,
  message: unknown
) =>
  identifier === 'vk-group' &&
  typeof message === 'string' &&
  VK_GROUP_SAFE_CONNECTION_MESSAGES.has(message)
    ? message
    : undefined;

export const runAnalyticsSafely = (capture: () => void) => {
  try {
    capture();
  } catch {
    // Analytics must never block a connection flow or its error UI.
  }
};

export const submitCustomFieldConnection = async ({
  fetcher,
  identifier,
  onboarding,
  data,
  connectPath = `/integrations/social-connect/${identifier}`,
  onFailed,
  onCompleted,
  onRedirect,
}: {
  fetcher: (url: string, init?: RequestInit) => Promise<Response>;
  identifier: string;
  onboarding?: boolean;
  data: FieldValues;
  connectPath?: string;
  onFailed: (message?: string, details?: string) => void;
  onCompleted: () => void;
  onRedirect: (url: string) => void;
}) => {
  try {
    const startResponse = await fetcher(
      `/integrations/social/${identifier}${
        onboarding ? '?onboarding=true' : ''
      }`
    );
    // a plan limit (402) is already surfaced by the fetch layer
    if (startResponse.status === 402) {
      return;
    }
    const startResult = await startResponse.json().catch(() => ({}));
    if (
      !startResponse.ok ||
      startResult.err ||
      !isUsableStartUrl(startResult.url)
    ) {
      onFailed();
      return;
    }

    const connectResponse = await fetcher(connectPath, {
      method: 'POST',
      body: JSON.stringify({
        state: startResult.url,
        code: Buffer.from(JSON.stringify(data)).toString('base64'),
        timezone: String(-new Date().getTimezoneOffset()),
      }),
    });
    const connectResult = await connectResponse.json().catch(() => ({}));
    if (!connectResponse.ok) {
      // The server marks the errors a provider wrote for the user
      if (
        connectResult.showToUser === true &&
        typeof connectResult.msg === 'string'
      ) {
        onFailed(undefined, connectResult.msg);
        return;
      }
      onFailed(
        getSafeCustomFieldConnectionFailureMessage(
          identifier,
          connectResult.msg
        )
      );
      return;
    }

    onCompleted();
    onRedirect(
      typeof connectResult.returnURL === 'string' && connectResult.returnURL
        ? connectResult.returnURL
        : `/launches?added=${identifier}&msg=Channel Updated${
            onboarding ? '&onboarding=true' : ''
          }`
    );
  } catch {
    onFailed();
  }
};

export const useAddProvider = (update?: () => void, invite?: boolean) => {
  const modal = useModals();
  const fetch = useFetch();
  return useCallback(async () => {
    const data = await (await fetch('/integrations')).json();
    modal.openModal({
      title: 'Add Channel',
      withCloseButton: true,
      children: (
        <AddProviderComponent invite={!!invite} update={update} {...data} />
      ),
    });
  }, []);
};
export const AddProviderButton: FC<{
  update?: () => void;
}> = (props) => {
  const { update } = props;
  const add = useAddProvider(update);
  const invite = useAddProvider(update, true);
  const t = useT();

  return (
    <div className="flex group-[.sidebar]:block gap-[8px]">
      <button
        className="flex-1 group-[.sidebar]:w-[100%] group-[.sidebar]:flex-none text-btnText bg-btnSimple h-[44px] pt-[12px] pb-[14px] ps-[16px] pe-[20px] justify-center items-center flex rounded-[8px] gap-[8px]"
        onClick={add}
      >
        <div>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 20 20"
            fill="none"
          >
            <path
              d="M1.66675 10.0417C3.35907 10.2299 4.93698 10.9884 6.14101 12.1924C7.34504 13.3964 8.10353 14.9743 8.29175 16.6667M1.66675 13.4167C2.46749 13.58 3.20253 13.9751 3.7804 14.553C4.35827 15.1309 4.75344 15.8659 4.91675 16.6667M1.66675 16.6667H1.67508M11.6667 17.5H14.3334C15.7335 17.5 16.4336 17.5 16.9684 17.2275C17.4388 16.9878 17.8212 16.6054 18.0609 16.135C18.3334 15.6002 18.3334 14.9001 18.3334 13.5V6.5C18.3334 5.09987 18.3334 4.3998 18.0609 3.86502C17.8212 3.39462 17.4388 3.01217 16.9684 2.77248C16.4336 2.5 15.7335 2.5 14.3334 2.5H5.66675C4.26662 2.5 3.56655 2.5 3.03177 2.77248C2.56137 3.01217 2.17892 3.39462 1.93923 3.86502C1.66675 4.3998 1.66675 5.09987 1.66675 6.5V6.66667"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="text-start text-[14px] group-[.sidebar]:hidden">
          {t('add_channel', 'Add Channel')}
        </div>
      </button>
      <button
        onClick={invite}
        data-tooltip-id="tooltip"
        data-tooltip-content={t(
          'invite_link',
          'Send Invite Link to a customer to add channel'
        )}
        className="group-[.sidebar]:hidden min-h-[44px] min-w-[44px] bg-btnSimple justify-center items-center flex rounded-[8px] cursor-pointer"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="20"
          height="20"
          viewBox="0 0 16 16"
          fill="none"
        >
          <g clipPath="url(#clip0_2452_193804)">
            <path
              d="M6.6668 8.66599C6.9531 9.04875 7.31837 9.36545 7.73783 9.59462C8.1573 9.82379 8.62114 9.96007 9.0979 9.99422C9.57466 10.0284 10.0532 9.95957 10.501 9.79251C10.9489 9.62546 11.3555 9.36404 11.6935 9.02599L13.6935 7.02599C14.3007 6.39732 14.6366 5.55531 14.629 4.68132C14.6215 3.80733 14.2709 2.97129 13.6529 2.35326C13.0348 1.73524 12.1988 1.38467 11.3248 1.37708C10.4508 1.36948 9.60881 1.70547 8.98013 2.31266L7.83347 3.45266M9.33347 7.33266C9.04716 6.94991 8.68189 6.6332 8.26243 6.40403C7.84297 6.17486 7.37913 6.03858 6.90237 6.00444C6.4256 5.97029 5.94708 6.03908 5.49924 6.20614C5.0514 6.3732 4.64472 6.63461 4.3068 6.97266L2.3068 8.97266C1.69961 9.60133 1.36363 10.4433 1.37122 11.3173C1.37881 12.1913 1.72938 13.0274 2.3474 13.6454C2.96543 14.2634 3.80147 14.614 4.67546 14.6216C5.54945 14.6292 6.39146 14.2932 7.02013 13.686L8.16013 12.546"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            ></path>
          </g>
          <defs>
            <clipPath id="clip0_2452_193804">
              <rect width="16" height="16" fill="textColor"></rect>
            </clipPath>
          </defs>
        </svg>
      </button>
    </div>
  );
};

export const UrlModal: FC<{
  gotoUrl(url: string): void;
}> = (props) => {
  const { gotoUrl } = props;
  const methods = useForm({
    mode: 'onChange',
  });

  const t = useT();

  const submit = useCallback(async (data: FieldValues) => {
    gotoUrl(data.url);
  }, []);
  return (
    <div className="rounded-[4px] border border-customColor6 bg-sixth px-[16px] pb-[16px] relative">
      <TopTitle title={`Instance URL`} />
      <button
        onClick={close}
        className="outline-none absolute end-[20px] top-[20px] mantine-UnstyledButton-root mantine-ActionIcon-root hover:bg-tableBorder cursor-pointer mantine-Modal-close mantine-1dcetaa"
        type="button"
      >
        <svg
          viewBox="0 0 15 15"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          width="16"
          height="16"
        >
          <path
            d="M11.7816 4.03157C12.0062 3.80702 12.0062 3.44295 11.7816 3.2184C11.5571 2.99385 11.193 2.99385 10.9685 3.2184L7.50005 6.68682L4.03164 3.2184C3.80708 2.99385 3.44301 2.99385 3.21846 3.2184C2.99391 3.44295 2.99391 3.80702 3.21846 4.03157L6.68688 7.49999L3.21846 10.9684C2.99391 11.193 2.99391 11.557 3.21846 11.7816C3.44301 12.0061 3.80708 12.0061 4.03164 11.7816L7.50005 8.31316L10.9685 11.7816C11.193 12.0061 11.5571 12.0061 11.7816 11.7816C12.0062 11.557 12.0062 11.193 11.7816 10.9684L8.31322 7.49999L11.7816 4.03157Z"
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
          ></path>
        </svg>
      </button>
      <FormProvider {...methods}>
        <form
          className="gap-[8px] flex flex-col"
          onSubmit={methods.handleSubmit(submit)}
        >
          <div className="pt-[10px]">
            <Input label="URL" name="url" />
          </div>
          <div>
            <Button type="submit">{t('connect', 'Connect')}</Button>
          </div>
        </form>
      </FormProvider>
    </div>
  );
};
export const CustomVariables: FC<{
  variables: CustomFieldDefinition[];
  customFieldsInstructions?: CustomFieldsInstructionsData;
  close?: () => void;
  identifier: string;
  gotoUrl(url: string): void;
  onboarding?: boolean;
  onStartFailure?: (safeMessage: string, details?: string) => void;
  onCompleted?: () => void;
}> = (props) => {
  const {
    close,
    gotoUrl,
    identifier,
    variables,
    onboarding,
    customFieldsInstructions,
    onStartFailure,
    onCompleted,
  } = props;
  const fetch = useFetch();
  const modals = useModals();
  const toaster = useToaster();
  const t = useT();
  const schema = useMemo(() => {
    return object({
      ...variables.reduce((aIcc, item) => {
        const splitter = item.validation.split('/');
        const regex = new RegExp(
          splitter.slice(1, -1).join('/'),
          splitter.pop()
        );
        const validationMessage = t(
          item.validationMessageTranslationKey ||
            item.validationMessage ||
            'field_is_invalid',
          item.validationMessage || 'This value is invalid.'
        );
        return {
          ...aIcc,
          [item.key]: string().matches(regex, validationMessage).required(),
        };
      }, {}),
    });
  }, [t, variables]);
  const methods = useForm({
    mode: 'onChange',
    resolver: yupResolver(schema),
    values: variables.reduce(
      (acc, item) => ({
        ...acc,
        ...(item.defaultValue
          ? {
              [item.key]: item.defaultValue,
            }
          : {}),
      }),
      {}
    ),
  });
  const submit = useCallback(
    async (data: FieldValues) => {
      const failStart = (message?: string, details?: string) => {
        const safeMessage = t(
          message || 'could_not_connect_to_platform',
          message || 'Could not connect to the platform'
        );
        if (onStartFailure) {
          onStartFailure(safeMessage, details);
        } else {
          toaster.show(details || safeMessage, 'warning');
        }
      };
      await submitCustomFieldConnection({
        fetcher: fetch,
        identifier,
        onboarding,
        data,
        connectPath: `/integrations/social-connect/${identifier}`,
        onFailed: failStart,
        onCompleted: () => onCompleted?.(),
        onRedirect: (url) => {
          modals.closeAll();
          gotoUrl(url);
        },
      });
    },
    [
      fetch,
      gotoUrl,
      identifier,
      modals,
      onboarding,
      onCompleted,
      onStartFailure,
      t,
      toaster,
    ]
  );

  return (
    <div className="rounded-[4px] relative">
      <FormProvider {...methods}>
        <form
          className="gap-[8px] flex flex-col pt-[10px]"
          onSubmit={methods.handleSubmit(submit)}
        >
          <CustomFieldsInstructions instructions={customFieldsInstructions} />
          {variables.map((variable) => (
            <div key={variable.key}>
              {variable.hint ? (
                <div className="flex flex-col gap-[6px]">
                  <div className="text-[14px] flex items-center gap-[6px]">
                    <span>{variable.label}</span>
                    <span
                      data-tooltip-id="tooltip"
                      data-tooltip-content={variable.hint}
                      className="w-[16px] h-[16px] rounded-full border border-textColor/60 text-textColor/60 flex items-center justify-center text-[11px] leading-none cursor-help select-none"
                    >
                      i
                    </span>
                  </div>
                  <Input
                    label=""
                    name={variable.key}
                    type={variable.type == 'text' ? 'text' : 'password'}
                    placeholder={
                      variable.placeholder || variable.placeholderTranslationKey
                        ? t(
                            variable.placeholderTranslationKey ||
                              variable.placeholder!,
                            variable.placeholder || ''
                          )
                        : undefined
                    }
                    translationKey={variable.translationKey}
                  />
                </div>
              ) : (
                <Input
                  label={variable.label}
                  name={variable.key}
                  type={variable.type == 'text' ? 'text' : 'password'}
                  placeholder={
                    variable.placeholder || variable.placeholderTranslationKey
                      ? t(
                          variable.placeholderTranslationKey ||
                            variable.placeholder!,
                          variable.placeholder || ''
                        )
                      : undefined
                  }
                  translationKey={variable.translationKey}
                />
              )}
            </div>
          ))}
          <div>
            <Button type="submit">{t('connect', 'Connect')}</Button>
          </div>
        </form>
      </FormProvider>
    </div>
  );
};
const ExtensionNotFound: FC = () => {
  const modals = useModals();
  const t = useT();
  return (
    <div className="flex flex-col gap-[16px] pt-[8px]">
      <p className="text-[14px] text-textColor/80">
        {t(
          'extension_not_available',
          'The browser extension is not installed. You need to install it before connecting this channel.'
        )}
      </p>
      <div className="flex gap-[10px]">
        <Button
          type="button"
          className="flex-1"
          onClick={() => {
            window.open(
              'https://chromewebstore.google.com/detail/postiz/cidhffagahknaeodkplfbcpfeielnkjl?hl=en',
              '_blank'
            );
            modals.closeCurrent();
          }}
        >
          {t('install_extension', 'Install Extension')}
        </Button>
        <Button
          type="button"
          className="flex-1 !bg-transparent border border-tableBorder text-textColor"
          onClick={() => modals.closeCurrent()}
        >
          {t('cancel', 'Cancel')}
        </Button>
      </div>
    </div>
  );
};

const ChromeExtensionWarning: FC<{
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ onConfirm, onCancel }) => {
  const modals = useModals();
  const t = useT();
  return (
    <div className="flex flex-col gap-[16px] pt-[8px]">
      <p className="text-[14px] text-textColor/80">
        {t(
          'chrome_extension_warning_intro',
          'This channel connects via the browser extension. Please be aware of the following:'
        )}
      </p>
      <ul className="flex flex-col gap-[8px] list-disc ps-[20px] text-[14px] text-textColor/80">
        <li>
          {t(
            'chrome_extension_warning_tos',
            'Using a browser extension to interact with a platform may violate its terms of service and could result in your account being suspended or banned.'
          )}
        </li>
        <li>
          {t(
            'chrome_extension_warning_unstable',
            'This method is not as reliable as native integrations and may experience random disconnections.'
          )}
        </li>
        <li>
          {t(
            'chrome_extension_warning_reconnect',
            'You may need to reconnect periodically if the session expires.'
          )}
        </li>
        <li>
          We will store your cookies securely to facilitate the connection.
        </li>
        <li>
          Vezdepost does not take responsibility for any issues arising or account
          termination due to the use of this method.
        </li>
      </ul>
      <div className="flex gap-[10px] mt-[8px]">
        <Button
          type="button"
          className="flex-1"
          onClick={() => {
            modals.closeCurrent();
            onConfirm();
          }}
        >
          {t('i_understand_continue', 'I understand, continue')}
        </Button>
        <Button
          type="button"
          className="flex-1 !bg-transparent border border-tableBorder text-textColor"
          onClick={() => {
            modals.closeCurrent();
            onCancel();
          }}
        >
          {t('cancel', 'Cancel')}
        </Button>
      </div>
    </div>
  );
};

type PickerVisibilityItem = {
  canConnect?: boolean;
  isExternal: boolean;
  isWeb3: boolean;
  isChromeExtension?: boolean;
  customFields?: unknown[];
};

export const isProviderVisibleInPicker = (
  item: PickerVisibilityItem,
  invite: boolean
) =>
  !invite ||
  (item.canConnect !== false &&
    !item.isExternal &&
    !item.isWeb3 &&
    !item.isChromeExtension &&
    !item.customFields);

// Unavailable ("Request") providers go to the end of the picker; the sort is
// stable, so both groups keep the order the backend returned.
export const byConnectableFirst = (
  a: { canConnect?: boolean },
  b: { canConnect?: boolean }
) => Number(a.canConnect === false) - Number(b.canConnect === false);

export const AddProviderComponent: FC<{
  social: Array<{
    identifier: string;
    name: string;
    toolTip?: string;
    canConnect?: boolean;
    isExternal: boolean;
    isWeb3: boolean;
    isChromeExtension?: boolean;
    extensionCookies?: Array<{
      name: string;
      domain: string;
    }>;
    customFields?: CustomFieldDefinition[];
    customFieldsInstructions?: CustomFieldsInstructionsData;
  }>;
  article: Array<{
    identifier: string;
    name: string;
  }>;
  invite: boolean;
  update?: () => void;
  onboarding?: boolean;
  isMobile?: boolean;
  /** Phone browser layout only (list instead of grid); no WebView behaviour. */
  compact?: boolean;
}> = (props) => {
  const { update, social, article, onboarding, isMobile, compact } = props;
  const listLayout = !!isMobile || !!compact;
  const { isGeneral, extensionId } = useVariables();
  const { data: storiesAvailability } = useTelegramStoriesAvailability();
  const { data: orgAvailability } = useIntegrationsAvailability();
  const toaster = useToaster();
  const router = useRouter();
  const fetch = useFetch();
  const modal = useModals();
  const analytics = useChannelConnectAnalytics();
  const t = useT();
  const getSocialLink = useCallback(
    (
        invite: boolean,
        identifier: string,
        isExternal: boolean,
        isWeb3: boolean,
        isChromeExtension?: boolean,
        customFields?: CustomFieldDefinition[],
        customFieldsInstructions?: CustomFieldsInstructionsData
      ) =>
      async () => {
        const connectionType = getConnectionType({
          isWeb3,
          isChromeExtension,
          isExternal,
          customFields,
        });
        const connectionContext = {
          platform: identifier,
          connectionType,
          invite,
          onboarding,
          mobile: isMobile,
        };
        runAnalyticsSafely(() => analytics.resetTerminal());
        runAnalyticsSafely(() => analytics.clicked(connectionContext));

        const onboardingParam = onboarding ? 'onboarding=true' : '';
        // `details` is only shown: analytics gets the generic message, the
        // text of a platform may name the server address
        const showStartFailure = (safeMessage: string, details?: string) => {
          runAnalyticsSafely(() =>
            analytics.failed(identifier, 'start', safeMessage)
          );
          modal.openModal({
            title: t(
              'channel_connection_error_title',
              'Could not connect the channel'
            ),
            withCloseButton: true,
            children: (
              <div className="flex flex-col gap-[10px] pt-[4px] text-[14px]">
                <p className="text-textColor/80">
                  {details || safeMessage}
                </p>
                <ChannelSupportLink
                  platform={identifier}
                  source="connection_error"
                >
                  {t(
                    'channel_connection_email_help',
                    "Email us — we'll help you set it up."
                  )}
                </ChannelSupportLink>
              </div>
            ),
          });
        };
        const getStartUrl = async (path: string) => {
          const safeMessage = t(
            'could_not_connect_to_platform',
            'Could not connect to the platform'
          );
          try {
            const response = await fetch(path);
            // a plan limit (402) is already surfaced by the fetch layer
            if (response.status === 402) {
              return;
            }
            const result = await response.json().catch(() => ({}));
            if (!response.ok || result.err || !isUsableStartUrl(result.url)) {
              showStartFailure(safeMessage);
              return;
            }
            return result.url as string;
          } catch {
            showStartFailure(safeMessage);
          }
        };
        const openWeb3 = async () => {
          const { component: Web3Providers } = web3List.find(
            (item) => item.identifier === identifier
          )!;
          const url = await getStartUrl(
            `/integrations/social/${identifier}${
              onboarding ? '?onboarding=true' : ''
            }`
          );
          if (!url) return;
          modal.openModal({
            title: `Add ${capitalize(identifier)}`,
            withCloseButton: true,
            ...(isMobile ? { removeLayout: true, fullScreen: true } : {}),
            classNames: {
              modal: 'bg-transparent text-textColor',
            },
            children: (
              <div
                {...(isMobile ? { className: 'h-full bg-black p-[20px]' } : {})}
              >
                <Web3Providers
                  onComplete={(code, newState) => {
                    window.location.href = `/integrations/social/${identifier}?code=${encodeURIComponent(code)}&state=${newState}${
                      onboarding ? '&onboarding=true' : ''
                    }`;
                  }}
                  nonce={url}
                />
              </div>
            ),
          });
          runAnalyticsSafely(() => analytics.started(connectionContext));
          return;
        };
        const gotoIntegration = async (externalUrl?: string) => {
          // Mobile WebView: reuse the existing `externalUrl` param to
          // carry the `postiz://` deep link so the backend redirects
          // back to the iOS/Android app after OAuth completes, instead
          // of the default web redirect.
          const params = [
            `externalUrl=${encodeURIComponent(externalUrl)}`,
            onboardingParam,
            isMobile
              ? `redirectUrl=${encodeURIComponent('postiz://integrations')}`
              : '',
          ]
            .filter(Boolean)
            .join('&');
          const url = await getStartUrl(
            `/integrations/social/${identifier}${params ? `?${params}` : ''}`
          );
          if (!url) return;
          if (!isExternal) {
            runAnalyticsSafely(() => analytics.started(connectionContext));
          }

          if (invite) {
            toaster.show(
              'Invite link copied to clipboard, link will be available for 1 hour',
              'success'
            );
            modal.closeAll();
            copy(url);
            return;
          }

          if (isMobile) {
            // In the mobile WebView the OAuth provider (Google, Facebook,
            // etc.) typically refuses in-WebView sign-in. Post the URL
            // out to React Native so it can open the system browser;
            // `window.open`/`location.href` aren't reliable here because
            // RN WebView doesn't always route them through the native
            // navigation intercept. The backend redirects back to the
            // app via `postiz://` once OAuth completes.
            const rn = (window as any).ReactNativeWebView;
            if (rn && typeof rn.postMessage === 'function') {
              rn.postMessage(JSON.stringify({ type: 'open-external', url }));
              return;
            }
            window.open(url, '_blank');
            return;
          }

          window.location.href = url;
        };
        if (isWeb3) {
          openWeb3();
          return;
        }
        if (isChromeExtension) {
          const confirmed = await new Promise<boolean>((resolve) => {
            modal.openModal({
              title: t('chrome_extension_notice', 'Browser Extension Notice'),
              withCloseButton: true,
              onClose: () => resolve(false),
              children: (
                <ChromeExtensionWarning
                  onConfirm={() => {
                    resolve(true);
                  }}
                  onCancel={() => {
                    resolve(false);
                  }}
                />
              ),
            });
          });
          if (!confirmed) {
            return;
          }
          if (
            !extensionId ||
            typeof chrome === 'undefined' ||
            !chrome.runtime?.sendMessage
          ) {
            const safeMessage = t(
              'extension_not_available',
              'The browser extension is not installed. You need to install it before connecting this channel.'
            );
            runAnalyticsSafely(() =>
              analytics.failed(identifier, 'start', safeMessage)
            );
            modal.openModal({
              title: t('extension_not_available_title', 'Extension Not Found'),
              withCloseButton: true,
              children: <ExtensionNotFound />,
            });
            return;
          }
          try {
            await new Promise<void>((resolve, reject) => {
              chrome.runtime.sendMessage(
                extensionId,
                { type: 'PING' },
                (response: any) => {
                  if (chrome.runtime.lastError || !response?.status) {
                    reject(new Error('Extension not reachable'));
                  } else {
                    resolve();
                  }
                }
              );
            });
          } catch {
            const safeMessage = t(
              'extension_not_installed',
              'The browser extension is not installed or not reachable.'
            );
            runAnalyticsSafely(() =>
              analytics.failed(identifier, 'start', safeMessage)
            );
            toaster.show(safeMessage, 'warning');
            return;
          }
          try {
            const cookieResponse = await new Promise<any>((resolve, reject) => {
              chrome.runtime.sendMessage(
                extensionId,
                { type: 'GET_COOKIES', provider: identifier },
                (response: any) => {
                  if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                  } else {
                    resolve(response);
                  }
                }
              );
            });
            if (!cookieResponse.success) {
              const safeMessage = t(
                'extension_cookies_missing',
                'Could not get cookies. Please log in to the platform first.'
              );
              runAnalyticsSafely(() =>
                analytics.failed(identifier, 'start', safeMessage)
              );
              toaster.show(cookieResponse.error || safeMessage, 'warning');
              return;
            }
            const url = await getStartUrl(
              `/integrations/social/${identifier}${
                onboarding ? '?onboarding=true' : ''
              }`
            );
            if (!url) return;
            runAnalyticsSafely(() => analytics.started(connectionContext));
            modal.closeAll();
            window.location.href = `/integrations/social/${identifier}?state=${url}&code=${Buffer.from(
              JSON.stringify(cookieResponse.cookies)
            ).toString('base64')}${onboarding ? '&onboarding=true' : ''}`;
          } catch {
            const safeMessage = t(
              'extension_communication_error',
              'Failed to communicate with the browser extension.'
            );
            runAnalyticsSafely(() =>
              analytics.failed(identifier, 'start', safeMessage)
            );
            toaster.show(safeMessage, 'warning');
          }
          return;
        }
        if (isExternal) {
          modal.openModal({
            title: 'URL',
            withCloseButton: true,
            ...(isMobile ? { removeLayout: true, fullScreen: true } : {}),
            classNames: {
              modal: 'bg-transparent text-textColor',
            },
            children: <UrlModal gotoUrl={gotoIntegration} />,
          });
          runAnalyticsSafely(() => analytics.started(connectionContext));
          return;
        }
        if (customFields) {
          modal.openModal({
            title: t('add_provider_title', 'Add Provider'),
            withCloseButton: true,
            ...(isMobile ? { removeLayout: true, fullScreen: true } : {}),
            classNames: {
              modal: 'bg-transparent text-textColor',
            },
            children: (
              <div
                {...(isMobile ? { className: 'h-full bg-black p-[20px]' } : {})}
              >
                <CustomVariables
                  identifier={identifier}
                  gotoUrl={(url: string) => router.push(url)}
                  variables={customFields}
                  customFieldsInstructions={customFieldsInstructions}
                  onboarding={onboarding}
                  onStartFailure={showStartFailure}
                  onCompleted={() =>
                    runAnalyticsSafely(() =>
                      analytics.completed(identifier, !!onboarding)
                    )
                  }
                />
              </div>
            ),
          });
          runAnalyticsSafely(() => analytics.started(connectionContext));
          return;
        }
        await gotoIntegration();
      },
    [
      analytics,
      extensionId,
      fetch,
      isMobile,
      modal,
      onboarding,
      router,
      t,
      toaster,
    ]
  );

  return (
    <div className="w-full flex flex-col gap-[20px] rounded-[4px] relative]">
      <div className="flex flex-col">
        <div
          className={clsx(
            listLayout && 'gap-[20px] flex flex-col',
            !listLayout &&
              'grid grid-cols-5 gap-[10px] justify-items-center justify-center mobile:!grid-cols-3',
            listLayout ? {} : onboarding ? 'grid-cols-9' : 'grid-cols-5'
          )}
        >
          {social
            .map((item) =>
              withOrgAvailability(item, orgAvailability?.unavailable)
            )
            .filter(
              (item) =>
                isProviderVisibleInPicker(item, props.invite) &&
                isStoriesProviderVisible(
                  item.identifier,
                  storiesAvailability?.available
                )
            )
            .sort(byConnectableFirst)
            .map((item) => (
              <ChannelPickerCard
                key={item.identifier}
                identifier={item.identifier}
                name={item.name}
                toolTip={item.toolTip}
                badge={
                  item.identifier === TELEGRAM_STORIES_PROVIDER
                    ? t('telegram_stories_premium_badge', 'Premium')
                    : undefined
                }
                canConnect={item.canConnect}
                isMobile={listLayout}
                requestLabel={t('request_platform', 'Request')}
                requestedLabel={t('platform_requested', 'Requested')}
                onConnect={
                  item.canConnect === false
                    ? undefined
                    : getSocialLink(
                        props.invite,
                        item.identifier,
                        item.isExternal,
                        item.isWeb3,
                        item.isChromeExtension,
                        item.customFields,
                        item.customFieldsInstructions
                      )
                }
                onRequest={() =>
                  runAnalyticsSafely(() =>
                    analytics.requestClicked(item.identifier, 'unavailable_channel')
                  )
                }
              />
            ))}
        </div>
        <p className="mt-[14px] text-[13px] text-textColor/70 text-center">
          {t('missing_platform_prompt', "Can't find the platform you need?")}{' '}
          <ChannelSupportLink source="channel_picker" className="underline">
            {t('missing_platform_email', "Email us — we'll try to add it.")}
          </ChannelSupportLink>
        </p>
      </div>
    </div>
  );
};
