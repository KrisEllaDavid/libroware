import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInstitution, useUpdateLibraryRules } from '../../context/InstitutionContext';
import { useToast } from '../../context/ToastContext';
import type { Institution } from '../../types';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  Input,
  PageHeader,
  Select,
  Skeleton,
} from '../ui';

/** Currencies offered in the picker; an install already using another keeps it. */
const CURRENCIES = ['XAF', 'XOF', 'CDF', 'NGN', 'GHS', 'KES', 'RWF', 'MAD', 'ZAR', 'EUR', 'USD', 'GBP'];

interface Draft {
  finesEnabled: boolean;
  fineRatePerDay: string;
  currency: string;
  reservationHoldHours: string;
}

const toDraft = (i: Institution): Draft => ({
  finesEnabled: i.finesEnabled,
  fineRatePerDay: String(i.fineRatePerDay),
  currency: i.currency,
  reservationHoldHours: String(i.reservationHoldHours),
});

function currencyName(code: string, language: string): string {
  try {
    return new Intl.DisplayNames([language], { type: 'currency' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Admin → Settings: how the library runs. Institution identity and branding join it later. */
const LibrarySettings: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const { institution } = useInstitution();
  const [save, { loading: saving }] = useUpdateLibraryRules();
  const [draft, setDraft] = useState<Draft | null>(null);

  // Start from the saved settings, and again after each save.
  useEffect(() => {
    if (institution) setDraft(toDraft(institution));
  }, [institution]);

  if (!institution || !draft) {
    return (
      <Card>
        <CardBody className="space-y-3">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </CardBody>
      </Card>
    );
  }

  const rate = Number(draft.fineRatePerDay);
  const hours = Number(draft.reservationHoldHours);
  const rateError =
    draft.fineRatePerDay.trim() === '' || !Number.isFinite(rate) || rate < 0
      ? t('settings.rateInvalid', 'Enter an amount of zero or more.')
      : null;
  const hoursError =
    !Number.isInteger(hours) || hours < 1 || hours > 720
      ? t('settings.holdInvalid', 'Enter a whole number of hours between 1 and 720.')
      : null;
  const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(institution));
  const canSave = dirty && !hoursError && !(draft.finesEnabled && rateError);

  const preview = (amount: number) => {
    try {
      return new Intl.NumberFormat(i18n.language, { style: 'currency', currency: draft.currency }).format(amount);
    } catch {
      return `${amount} ${draft.currency}`;
    }
  };

  const currencies = CURRENCIES.includes(draft.currency) ? CURRENCIES : [draft.currency, ...CURRENCIES];

  const onSave = async () => {
    try {
      await save({
        variables: {
          input: {
            finesEnabled: draft.finesEnabled,
            // The rate and currency are kept while fines are off, ready for
            // the day they are switched back on.
            ...(!rateError && { fineRatePerDay: rate }),
            currency: draft.currency,
            reservationHoldHours: hours,
          },
        },
      });
      addToast(t('settings.saved', 'Settings saved'), 'success');
    } catch (e) {
      addToast((e as Error).message, 'error');
    }
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="settings"
        eyebrow={t('settings.eyebrow', 'Administration')}
        title={t('settings.title', 'Settings')}
        description={t('settings.subtitle', 'How your library runs: late fines and reservations.')}
      />

      <Card>
        <CardHeader
          title={t('settings.finesTitle', 'Late fines')}
          description={t(
            'settings.finesDescription',
            'Charge members for each day a book comes back late. When this is off, nothing about fines appears anywhere in the app.'
          )}
        />
        <CardBody className="space-y-5">
          <Checkbox
            checked={draft.finesEnabled}
            onChange={(e) => setDraft({ ...draft, finesEnabled: e.target.checked })}
            label={t('settings.finesEnabled', 'Charge late fines')}
            description={t(
              'settings.finesEnabledHint',
              'Fines already recorded are kept, and come back into view if you switch this on again.'
            )}
          />

          {draft.finesEnabled && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Input
                type="number"
                min="0"
                step="50"
                inputMode="decimal"
                label={t('settings.rateLabel', 'Fine per day late')}
                value={draft.fineRatePerDay}
                onChange={(e) => setDraft({ ...draft, fineRatePerDay: e.target.value })}
                error={rateError}
                hint={
                  rateError
                    ? undefined
                    : t('settings.ratePreview', {
                        amount: preview(rate * 3),
                        defaultValue: `A book returned 3 days late: ${preview(rate * 3)}`,
                      })
                }
              />
              <Select
                label={t('settings.currency', 'Currency')}
                value={draft.currency}
                onChange={(e) => setDraft({ ...draft, currency: e.target.value })}
              >
                {currencies.map((code) => (
                  <option key={code} value={code}>
                    {code} · {currencyName(code, i18n.language)}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={t('settings.reservationsTitle', 'Reservations')}
          description={t(
            'settings.reservationsDescription',
            'When a reserved book comes back, it is held for the first member waiting for it.'
          )}
        />
        <CardBody>
          <Input
            type="number"
            min="1"
            max="720"
            step="1"
            inputMode="numeric"
            label={t('settings.holdLabel', 'Hold a returned copy for (hours)')}
            value={draft.reservationHoldHours}
            onChange={(e) => setDraft({ ...draft, reservationHoldHours: e.target.value })}
            error={hoursError}
            wrapperClassName="sm:max-w-xs"
          />
        </CardBody>
      </Card>

      <div className="flex justify-end gap-2">
        <Button onClick={() => setDraft(toDraft(institution))} disabled={!dirty || saving}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button variant="primary" icon="check" onClick={onSave} disabled={!canSave} loading={saving}>
          {t('settings.save', 'Save settings')}
        </Button>
      </div>
    </div>
  );
};

export default LibrarySettings;
