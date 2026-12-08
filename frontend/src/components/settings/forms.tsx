/**
 * The institution's profile and library rules as form fields, shared by the
 * setup wizard and Admin → Settings so both ask the same questions the same way.
 *
 * Drafts hold strings (what the inputs hold); the *Input functions turn them
 * into what the API takes.
 */

import React from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { Institution, InstitutionType } from '../../types';
import { Checkbox, Input, Select } from '../ui';

// ── Profile ─────────────────────────────────────────────────────────────────

export interface ProfileDraft {
  name: string;
  shortName: string;
  type: InstitutionType;
  address: string;
  email: string;
  phone: string;
  website: string;
  primaryColor: string;
  accentColor: string;
  defaultLanguage: string;
}

export const toProfileDraft = (i: Institution): ProfileDraft => ({
  name: i.name,
  shortName: i.shortName ?? '',
  type: i.type,
  address: i.address ?? '',
  email: i.email ?? '',
  phone: i.phone ?? '',
  website: i.website ?? '',
  primaryColor: i.primaryColor,
  accentColor: i.accentColor,
  defaultLanguage: i.defaultLanguage,
});

export const profileInput = (d: ProfileDraft) => ({ ...d, name: d.name.trim() });

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEX = /^#[0-9a-f]{6}$/i;

export function profileErrors(d: ProfileDraft, t: TFunction) {
  return {
    name: d.name.trim().length < 2 ? t('wizard.nameRequired', "Enter the institution's name.") : null,
    email: d.email.trim() && !EMAIL.test(d.email.trim()) ? t('wizard.emailInvalid', 'Enter a valid email address.') : null,
    primaryColor: HEX.test(d.primaryColor) ? null : t('wizard.colourInvalid', 'Use a colour like #1F7454.'),
    accentColor: HEX.test(d.accentColor) ? null : t('wizard.colourInvalid', 'Use a colour like #1F7454.'),
  };
}

export const hasErrors = (errors: Record<string, string | null>) => Object.values(errors).some(Boolean);

/** WCAG contrast ratio between a colour and white (buttons put white text on the main colour). */
export function contrastWithWhite(hex: string): number {
  if (!HEX.test(hex)) return 21;
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return 1.05 / (luminance + 0.05);
}

const ColourField: React.FC<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  hint?: string;
}> = ({ label, value, onChange, error, hint }) => (
  <Input
    label={label}
    value={value}
    onChange={(e) => onChange(e.target.value.trim())}
    error={error}
    hint={hint}
    maxLength={7}
    spellCheck={false}
    autoCapitalize="characters"
    trailing={
      <input
        type="color"
        aria-label={label}
        value={HEX.test(value) ? value : '#000000'}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        className="h-7 w-9 cursor-pointer rounded border border-gray-200 bg-transparent p-0.5 dark:border-gray-700"
      />
    }
  />
);

export const ProfileFields: React.FC<{
  draft: ProfileDraft;
  onChange: (draft: ProfileDraft) => void;
  /** Errors show once the person has tried to go on. */
  showErrors: boolean;
}> = ({ draft, onChange, showErrors }) => {
  const { t } = useTranslation();
  const errors = profileErrors(draft, t);
  const shown = (key: keyof typeof errors) => (showErrors ? errors[key] : null);
  const set = <K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) => onChange({ ...draft, [key]: value });
  const lowContrast = HEX.test(draft.primaryColor) && contrastWithWhite(draft.primaryColor) < 4.5;

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <Input
          label={t('wizard.name', 'Full name')}
          value={draft.name}
          onChange={(e) => set('name', e.target.value)}
          placeholder={t('wizard.namePlaceholder', 'Université de Douala')}
          error={shown('name')}
          maxLength={200}
          required
          wrapperClassName="sm:col-span-2"
        />
        <Input
          label={t('wizard.shortName', 'Short name')}
          value={draft.shortName}
          onChange={(e) => set('shortName', e.target.value)}
          placeholder={t('wizard.shortNamePlaceholder', 'UDo')}
          hint={t('wizard.shortNameHint', 'Shown on phones under the app icon.')}
          maxLength={30}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          label={t('wizard.type', 'Type')}
          value={draft.type}
          onChange={(e) => set('type', e.target.value as InstitutionType)}
        >
          <option value="UNIVERSITY">{t('wizard.types.UNIVERSITY', 'University')}</option>
          <option value="SCHOOL">{t('wizard.types.SCHOOL', 'School')}</option>
          <option value="INSTITUTE">{t('wizard.types.INSTITUTE', 'Institute')}</option>
          <option value="OTHER">{t('wizard.types.OTHER', 'Other')}</option>
        </Select>
        <Select
          label={t('wizard.language', 'Default language')}
          hint={t('wizard.languageHint', 'Each person can still switch language.')}
          value={draft.defaultLanguage}
          onChange={(e) => set('defaultLanguage', e.target.value)}
        >
          <option value="fr">Français</option>
          <option value="en">English</option>
        </Select>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label={t('wizard.address', 'Address')}
          value={draft.address}
          onChange={(e) => set('address', e.target.value)}
          maxLength={300}
          wrapperClassName="sm:col-span-2"
        />
        <Input
          type="email"
          inputMode="email"
          autoCapitalize="none"
          label={t('wizard.email', 'Contact email')}
          value={draft.email}
          onChange={(e) => set('email', e.target.value)}
          error={shown('email')}
          maxLength={200}
        />
        <Input
          type="tel"
          inputMode="tel"
          label={t('wizard.phone', 'Phone')}
          value={draft.phone}
          onChange={(e) => set('phone', e.target.value)}
          maxLength={50}
        />
        <Input
          inputMode="url"
          autoCapitalize="none"
          label={t('wizard.website', 'Website')}
          value={draft.website}
          onChange={(e) => set('website', e.target.value)}
          placeholder="www.univ-x.cm"
          maxLength={300}
          wrapperClassName="sm:col-span-2"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <ColourField
          label={t('wizard.primaryColor', 'Main colour')}
          value={draft.primaryColor}
          onChange={(v) => set('primaryColor', v)}
          error={errors.primaryColor && (showErrors || draft.primaryColor.length === 7) ? errors.primaryColor : null}
          hint={
            lowContrast
              ? t('wizard.lowContrast', 'White text on this colour is hard to read; a darker shade works better.')
              : t('wizard.primaryHint', 'Buttons, links and the header.')
          }
        />
        <ColourField
          label={t('wizard.accentColor', 'Accent colour')}
          value={draft.accentColor}
          onChange={(v) => set('accentColor', v)}
          error={errors.accentColor && (showErrors || draft.accentColor.length === 7) ? errors.accentColor : null}
          hint={t('wizard.accentHint', 'Highlights and badges.')}
        />
      </div>
    </div>
  );
};

// ── Library rules ───────────────────────────────────────────────────────────

/** Currencies offered in the picker; an install already using another keeps it. */
const CURRENCIES = ['XAF', 'XOF', 'CDF', 'NGN', 'GHS', 'KES', 'RWF', 'MAD', 'ZAR', 'EUR', 'USD', 'GBP'];

export interface RulesDraft {
  finesEnabled: boolean;
  fineRatePerDay: string;
  currency: string;
  reservationHoldHours: string;
}

export const toRulesDraft = (i: Institution): RulesDraft => ({
  finesEnabled: i.finesEnabled,
  fineRatePerDay: String(i.fineRatePerDay),
  currency: i.currency,
  reservationHoldHours: String(i.reservationHoldHours),
});

export function rulesErrors(d: RulesDraft, t: TFunction) {
  const rate = Number(d.fineRatePerDay);
  const hours = Number(d.reservationHoldHours);
  return {
    // A bad rate only matters while fines are on.
    fineRatePerDay:
      d.finesEnabled && (d.fineRatePerDay.trim() === '' || !Number.isFinite(rate) || rate < 0)
        ? t('settings.rateInvalid', 'Enter an amount of zero or more.')
        : null,
    reservationHoldHours:
      !Number.isInteger(hours) || hours < 1 || hours > 720
        ? t('settings.holdInvalid', 'Enter a whole number of hours between 1 and 720.')
        : null,
  };
}

export function rulesInput(d: RulesDraft) {
  const rate = Number(d.fineRatePerDay);
  return {
    finesEnabled: d.finesEnabled,
    // The rate and currency are kept while fines are off, ready for the day
    // they are switched back on.
    ...(d.fineRatePerDay.trim() !== '' && Number.isFinite(rate) && rate >= 0 && { fineRatePerDay: rate }),
    currency: d.currency,
    reservationHoldHours: Number(d.reservationHoldHours),
  };
}

function currencyName(code: string, language: string): string {
  try {
    return new Intl.DisplayNames([language], { type: 'currency' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export const FineRulesFields: React.FC<{ draft: RulesDraft; onChange: (draft: RulesDraft) => void }> = ({
  draft,
  onChange,
}) => {
  const { t, i18n } = useTranslation();
  const errors = rulesErrors(draft, t);
  const rate = Number(draft.fineRatePerDay);
  const currencies = CURRENCIES.includes(draft.currency) ? CURRENCIES : [draft.currency, ...CURRENCIES];

  const preview = (amount: number) => {
    try {
      return new Intl.NumberFormat(i18n.language, { style: 'currency', currency: draft.currency }).format(amount);
    } catch {
      return `${amount} ${draft.currency}`;
    }
  };

  return (
    <div className="space-y-5">
      <Checkbox
        checked={draft.finesEnabled}
        onChange={(e) => onChange({ ...draft, finesEnabled: e.target.checked })}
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
            onChange={(e) => onChange({ ...draft, fineRatePerDay: e.target.value })}
            error={errors.fineRatePerDay}
            hint={
              errors.fineRatePerDay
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
            onChange={(e) => onChange({ ...draft, currency: e.target.value })}
          >
            {currencies.map((code) => (
              <option key={code} value={code}>
                {code} · {currencyName(code, i18n.language)}
              </option>
            ))}
          </Select>
        </div>
      )}
    </div>
  );
};

export const HoldHoursField: React.FC<{ draft: RulesDraft; onChange: (draft: RulesDraft) => void }> = ({
  draft,
  onChange,
}) => {
  const { t } = useTranslation();
  return (
    <Input
      type="number"
      min="1"
      max="720"
      step="1"
      inputMode="numeric"
      label={t('settings.holdLabel', 'Hold a returned copy for (hours)')}
      value={draft.reservationHoldHours}
      onChange={(e) => onChange({ ...draft, reservationHoldHours: e.target.value })}
      error={rulesErrors(draft, t).reservationHoldHours}
      wrapperClassName="sm:max-w-xs"
    />
  );
};
