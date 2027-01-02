'use client';

import React, { FC, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Logo } from '@gitroom/frontend/components/new-layout/logo';
import { OAuthSelfHosted } from '@gitroom/frontend/components/oauth/self.hosted.component';
import useSWR from 'swr';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

interface AuthorizeAccess {
  allowed: boolean;
  own: boolean;
  email: string;
  organizationId: string;
  organization: string;
}

// Whose access is given; checked again when the person returns to the tab,
// the organization may have been switched in another one
const useAuthorizeAccess = (clientId: string | null, logged: boolean) => {
  const fetch = useFetch();
  const load = useCallback(async (url: string): Promise<AuthorizeAccess> => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error('Failed to check access');
    }
    return response.json();
  }, []);
  return useSWR(
    logged && clientId
      ? `/oauth/authorize/access?client_id=${encodeURIComponent(clientId)}`
      : null,
    load,
    { revalidateOnFocus: true }
  );
};

export const OAuthAuthorize: FC<{ logged: boolean }> = ({ logged }) => {
  const searchParams = useSearchParams();
  const fetch = useFetch();
  const t = useT();
  const [appInfo, setAppInfo] = useState<any>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState('');
  const [selfHosted, setSelfHosted] = useState(false);

  const clientId = searchParams.get('client_id');
  const responseType = searchParams.get('response_type');
  const state = searchParams.get('state');
  const redirectUri = searchParams.get('redirect_uri');
  const codeChallenge = searchParams.get('code_challenge');
  const codeChallengeMethod = searchParams.get('code_challenge_method');
  const resource = searchParams.get('resource');
  const {
    data: access,
    error: accessError,
    mutate: refreshAccess,
  } = useAuthorizeAccess(clientId, logged);

  useEffect(() => {
    if (!clientId || !responseType) {
      setError('Missing required parameters (client_id, response_type)');
      setLoading(false);
      return;
    }
    if (responseType !== 'code') {
      setError('Only response_type=code is supported');
      setLoading(false);
      return;
    }

    const params = new URLSearchParams({
      client_id: clientId,
      response_type: responseType,
      ...(state ? { state } : {}),
      ...(redirectUri ? { redirect_uri: redirectUri } : {}),
      ...(codeChallenge ? { code_challenge: codeChallenge } : {}),
      ...(codeChallengeMethod
        ? { code_challenge_method: codeChallengeMethod }
        : {}),
      ...(resource ? { resource } : {}),
    });

    fetch(`/oauth/authorize?${params}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) {
          setError(
            data.error === 'invalid_redirect_uri'
              ? data.error
              : data.message || 'Invalid OAuth request'
          );
        } else {
          setAppInfo(data);
        }
        setLoading(false);
      })
      .catch(() => {
        setError('Failed to validate OAuth request');
        setLoading(false);
      });
  }, [
    clientId,
    responseType,
    state,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    resource,
  ]);

  const handleAction = useCallback(
    async (action: 'approve' | 'deny') => {
      setSubmitting(true);
      setFailed('');
      let reason = 'failed';
      try {
        const result = await (
          await fetch('/oauth/authorize', {
            method: 'POST',
            body: JSON.stringify({
              client_id: clientId,
              state,
              action,
              ...(access ? { organization_id: access.organizationId } : {}),
              ...(redirectUri ? { redirect_uri: redirectUri } : {}),
              ...(codeChallenge ? { code_challenge: codeChallenge } : {}),
              ...(codeChallengeMethod
                ? { code_challenge_method: codeChallengeMethod }
                : {}),
            }),
          })
        ).json();

        if (result.redirect) {
          window.location.href = result.redirect;
          return;
        }
        if (result.error === 'organization_changed') {
          reason = result.error;
        }
      } catch {
        // shown below, like an answer without a redirect
      }
      await refreshAccess().catch((): void => undefined);
      setFailed(reason);
      setSubmitting(false);
    },
    [
      clientId,
      state,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      access,
      refreshAccess,
    ]
  );

  // Sign in (or sign up) and land back on this same request
  const signIn = useCallback(() => {
    window.location.href = `/auth/login?returnUrl=${encodeURIComponent(
      window.location.href
    )}`;
  }, []);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-white relative overflow-hidden">
        <div className="absolute inset-0 opacity-30">
          <div className="absolute top-[20%] left-[10%] w-[300px] h-[300px] bg-[#612BD3] rounded-full blur-[120px]" />
          <div className="absolute bottom-[20%] right-[10%] w-[250px] h-[250px] bg-[#FC69FF] rounded-full blur-[120px]" />
        </div>
        <div className="relative z-10 text-center">
          <div className="flex justify-center mb-[24px]">
            <Logo />
          </div>
          <div className="text-[16px] text-gray-400">
            {t('oauth_please_wait', 'Please wait...')}
          </div>
          <div className="mt-[32px] flex justify-center">
            <div className="w-[48px] h-[48px] border-[3px] border-[#612BD3] border-t-transparent rounded-full animate-spin" />
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center text-white relative overflow-hidden">
        <div className="absolute inset-0 opacity-30">
          <div className="absolute top-[20%] left-[10%] w-[300px] h-[300px] bg-[#612BD3] rounded-full blur-[120px]" />
          <div className="absolute bottom-[20%] right-[10%] w-[250px] h-[250px] bg-[#FC69FF] rounded-full blur-[120px]" />
        </div>
        <div className="relative z-10 text-center">
          <div className="flex justify-center mb-[24px]">
            <Logo />
          </div>
          <div className="w-[80px] h-[80px] mx-auto mb-[24px] rounded-full bg-red-500/20 flex items-center justify-center">
            <svg
              className="w-[40px] h-[40px] text-red-500"
              fill="currentColor"
              viewBox="0 0 20 20"
            >
              <path
                fillRule="evenodd"
                d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                clipRule="evenodd"
              />
            </svg>
          </div>
          <div className="text-[28px] font-semibold mb-[12px]">
            {t('oauth_error_title', 'Authorization Error')}
          </div>
          <div className="text-[16px] text-gray-400 max-w-[400px]">
            {error === 'invalid_redirect_uri'
              ? t(
                  'oauth_address_not_trusted',
                  'This app can not be connected: its address is not on our trusted list.'
                )
              : error}
          </div>
        </div>
      </div>
    );
  }

  if (!appInfo) {
    return null;
  }

  const { kind, host } = appInfo;
  const refused = !!access && !access.allowed;
  const own = kind === 'organization' && !!access?.own && !refused;
  // The picture and the description are shown for these apps only
  const known = own || kind === 'trusted';

  return (
    <div className="flex flex-1 items-center justify-center text-white relative overflow-hidden">
      <div className="absolute inset-0 opacity-30">
        <div className="absolute top-[20%] left-[10%] w-[300px] h-[300px] bg-[#612BD3] rounded-full blur-[120px]" />
        <div className="absolute bottom-[20%] right-[10%] w-[250px] h-[250px] bg-[#FC69FF] rounded-full blur-[120px]" />
      </div>

      <div className="relative z-10 w-full max-w-[500px] mx-auto px-[20px]">
        <div className="flex justify-center mb-[32px]">
          <Logo />
        </div>

        <div className="bg-[#1A1919] rounded-[16px] p-[32px] flex flex-col gap-[24px]">
          <div className="flex flex-col items-center gap-[16px]">
            {known && appInfo.app.picture?.path && (
              <img
                src={appInfo.app.picture.path}
                alt=""
                className="w-[64px] h-[64px] rounded-full object-cover"
              />
            )}
            <div className="flex flex-col items-center gap-[4px] text-center max-w-full">
              <div className="text-[14px] text-gray-400">
                {t('oauth_access_goes_to', 'Access will go to:')}
              </div>
              {kind === 'device' && (
                <h2 className="text-[24px] font-semibold">
                  {t('oauth_app_on_device', 'an app on this device')}
                </h2>
              )}
              {own && (
                <h2 className="text-[24px] font-semibold">
                  {t('oauth_app_of_organization', "your organization's app")}
                </h2>
              )}
              {!!host && (
                <div
                  className={
                    own
                      ? 'text-[16px] break-all'
                      : 'text-[24px] font-semibold break-all'
                  }
                >
                  {host}
                </div>
              )}
            </div>
            <div className="text-[14px] text-gray-400 text-center break-words max-w-full">
              <span>{t('oauth_calls_itself', 'The app calls itself:')}</span>{' '}
              <span className="text-white">{appInfo.app.name}</span>
            </div>
            {known && appInfo.app.description && (
              <div className="text-gray-400 text-center text-[14px]">
                {appInfo.app.description}
              </div>
            )}
          </div>

          {selfHosted ? (
            <OAuthSelfHosted
              appName={appInfo.app.name}
              askEmail={!!appInfo.selfHostedEmail}
              params={{
                client_id: clientId,
                state,
                redirect_uri: redirectUri,
                code_challenge: codeChallenge,
                code_challenge_method: codeChallengeMethod,
                resource,
              }}
              onBack={() => setSelfHosted(false)}
            />
          ) : (
            <>
              <div className="border-t border-[#2A2929] pt-[16px]">
                <div className="text-[14px] text-gray-400 mb-[12px]">
                  {t(
                    'oauth_requests_access',
                    'This application is requesting access to your Vezdepost account. It will be able to:'
                  )}
                </div>
                <ul className="text-[14px] list-disc list-inside space-y-[4px]">
                  <li>
                    {t(
                      'oauth_can_access_channels',
                      'Access your integrations and channels'
                    )}
                  </li>
                  <li>
                    {t(
                      'oauth_can_create_posts',
                      'Create and schedule posts on your behalf'
                    )}
                  </li>
                  <li>
                    {t('oauth_can_read_analytics', 'Read your post analytics')}
                  </li>
                </ul>
              </div>

              {!!access && (
                <div className="border-t border-[#2A2929] pt-[16px] flex flex-col gap-[4px] text-[14px] break-words">
                  <div>
                    <span className="text-gray-400">
                      {t('oauth_account', 'Account')}:
                    </span>{' '}
                    <span>{access.email}</span>
                  </div>
                  <div>
                    <span className="text-gray-400">
                      {t('oauth_organization', 'Organization')}:
                    </span>{' '}
                    <span>{access.organization}</span>
                  </div>
                </div>
              )}

              {!refused && (
                <div className="text-[14px]">
                  {t(
                    'oauth_started_by_you',
                    'Allow only if you have just started connecting in this app yourself.'
                  )}
                </div>
              )}

              {refused && (
                <div role="alert" className="text-[14px] text-red-400">
                  {t(
                    'oauth_other_organization',
                    'This app was created in another organization. If it is yours, switch to its organization and start connecting again.'
                  )}
                </div>
              )}
              {!!accessError && (
                <div role="alert" className="text-[14px] text-red-400">
                  {t(
                    'oauth_access_check_failed',
                    'We could not check access. Reload the page.'
                  )}
                </div>
              )}
              {!!failed && !refused && (
                <div role="alert" className="text-[14px] text-red-400">
                  {failed === 'organization_changed'
                    ? t(
                        'oauth_organization_changed',
                        'The organization was switched while this screen was open. Check it and try again.'
                      )
                    : t(
                        'oauth_failed',
                        'Authorization failed. Start connecting again.'
                      )}
                </div>
              )}

              {refused ? null : logged ? (
                <div className="flex gap-[12px]">
                  <button
                    onClick={() => handleAction('approve')}
                    disabled={submitting || !access || !!accessError}
                    className="flex-1 bg-[#612BD3] hover:bg-[#7B3FF2] disabled:opacity-50 text-white rounded-[8px] py-[10px] px-[16px] text-[14px] font-semibold transition-colors"
                  >
                    {t('oauth_authorize', 'Authorize')}
                  </button>
                  <button
                    onClick={() => handleAction('deny')}
                    disabled={submitting}
                    className="flex-1 bg-[#2A2929] hover:bg-[#3A3939] disabled:opacity-50 text-white rounded-[8px] py-[10px] px-[16px] text-[14px] font-semibold transition-colors"
                  >
                    {t('oauth_deny', 'Deny')}
                  </button>
                </div>
              ) : (
                <button
                  onClick={signIn}
                  className="bg-[#612BD3] hover:bg-[#7B3FF2] text-white rounded-[8px] py-[10px] px-[16px] text-[14px] font-semibold transition-colors"
                >
                  {t('oauth_sign_in', 'Sign in to Vezdepost')}
                </button>
              )}

              {!!appInfo.selfHosted && (
                <button
                  onClick={() => setSelfHosted(true)}
                  disabled={submitting}
                  className="text-[14px] text-gray-400 hover:text-white disabled:opacity-50 transition-colors"
                >
                  {t('oauth_use_self_hosted', 'Use self-hosted')}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
