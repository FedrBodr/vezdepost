'use client';

import React, { FC, useCallback, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { Input } from '@gitroom/react/form/input';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { Button } from '@gitroom/react/form/button';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { setCookie } from '@gitroom/frontend/components/layout/layout.context';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { TrashIcon } from '@gitroom/frontend/components/ui/icons';

const DeleteAccountConfirm: FC<{
  onConfirm: (body: { password?: string; email?: string }) => void;
}> = ({ onConfirm }) => {
  const t = useT();
  const user = useUser();
  const modals = useModals();
  const [value, setValue] = useState('');
  const withPassword = user?.providerName === 'LOCAL';

  const submit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!value) {
        return;
      }
      modals.closeCurrent();
      onConfirm(withPassword ? { password: value } : { email: value });
    },
    [value, withPassword, onConfirm]
  );

  return (
    <form onSubmit={submit}>
      <div className="relative flex gap-[10px] flex-col flex-1 p-[16px] pt-0">
        <div className="text-[14px]">
          {t(
            'delete_account_confirm',
            'Your account, organizations, channels and posts will be deleted. This action cannot be undone, are you sure?'
          )}
        </div>
        {withPassword ? (
          <Input
            disableForm={true}
            removeError={true}
            type="password"
            autoComplete="current-password"
            name="password"
            label={t(
              'delete_account_enter_password',
              'Enter your password to confirm'
            )}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        ) : (
          <Input
            disableForm={true}
            removeError={true}
            type="email"
            name="email"
            label={t(
              'delete_account_enter_email',
              'Type your email address to confirm: {{email}}',
              { email: user?.email }
            )}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
        <Button
          type="submit"
          className="mt-[18px] !bg-red-800"
          disabled={!value}
        >
          {t('yes_delete_my_account', 'Yes, delete my account')}
        </Button>
      </div>
    </form>
  );
};

const DeleteAccountComponent: FC<{ isLink?: boolean }> = ({ isLink }) => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const modals = useModals();
  const { isSecured } = useVariables();
  const [loading, setLoading] = useState(false);

  const deleteAccount = useCallback(
    async (body: { password?: string; email?: string }) => {
      setLoading(true);
      try {
        const response = await fetch('/user/delete-account', {
          method: 'POST',
          body: JSON.stringify(body),
        });

        if (response.status !== 200 && response.status !== 201) {
          const { message } = await response.json().catch(() => ({
            message: '',
          }));
          toaster.show(
            message ||
              t('could_not_delete_account', 'Could not delete your account'),
            'warning'
          );
          return;
        }

        if (!isSecured) {
          setCookie('auth', '', -10);
        }
        window.location.href = '/';
      } finally {
        setLoading(false);
      }
    },
    [isSecured]
  );

  const openConfirm = useCallback(() => {
    modals.openModal({
      classNames: {
        modal: 'bg-transparent text-textColor',
      },
      title: t('delete_account', 'Delete Account'),
      withCloseButton: true,
      children: <DeleteAccountConfirm onConfirm={deleteAccount} />,
    });
  }, [deleteAccount, t]);

  const loadingOverlay = loading && (
    <div className="text-textColor fixed start-0 top-0 bg-primary/80 z-[500] w-full h-full animate-fade flex flex-col items-center justify-center gap-[24px]">
      <div className="w-[48px] h-[48px] border-[3px] border-forth border-t-transparent rounded-full animate-spin" />
      <div className="text-[20px] font-semibold">
        {t('deleting_your_account', 'Deleting your account...')}
      </div>
      <div className="text-[14px] text-textItemBlur">
        {t(
          'deleting_your_account_description',
          'We are removing your channels and posts, this can take a while. Please don’t close this window.'
        )}
      </div>
    </div>
  );

  if (isLink) {
    return (
      <>
        {loadingOverlay}
        <div
          className="cursor-pointer flex items-center gap-[8px] text-red-400 hover:text-red-500 text-[14px]"
          onClick={openConfirm}
        >
          <TrashIcon size={16} />
          <div>{t('delete_account', 'Delete Account')}</div>
        </div>
      </>
    );
  }

  return (
    <div className="my-[16px] mt-[16px] bg-sixth border-fifth border rounded-[4px] p-[24px] flex flex-col gap-[24px]">
      {loadingOverlay}
      <div className="mt-[4px]">{t('delete_account', 'Delete Account')}</div>
      <div className="flex items-center justify-between">
        <div className="flex flex-col">
          <div className="text-[14px]">
            {t('delete_your_account', 'Delete your account')}
          </div>
          <div className="text-[12px] text-textItemBlur">
            {t(
              'delete_account_description',
              'Your account, organizations and channels will be deleted permanently'
            )}
          </div>
        </div>
        <Button
          className="!bg-red-800"
          loading={loading}
          onClick={openConfirm}
        >
          {t('delete_account', 'Delete Account')}
        </Button>
      </div>
    </div>
  );
};

export default DeleteAccountComponent;
