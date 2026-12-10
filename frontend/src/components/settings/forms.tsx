/**
 * The institution's profile and library rules as form fields, shared by the
 * setup wizard and Admin → Settings so both ask the same questions the same way.
 *
 * Drafts hold strings (what the inputs hold); the *Input functions turn them
 * into what the API takes.
 */

import React, { useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { Institution, InstitutionType, MemberCategory } from '../../types';
import { CATEGORIES, categoryLabel } from '../members/memberFields';
import { Button, Checkbox, Icon, Input, Select, cn } from '../ui';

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
          hint={t('wizard.shortNameHint', 'Used where space is short, such as the header.')}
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

// ── Logo ────────────────────────────────────────────────────────────────────

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'];
const LOGO_MAX_BYTES = 5 * 1024 * 1024;

/** The picked file as a data URL; rejects with a message for the person. */
function readLogo(file: File, t: TFunction): Promise<string> {
  if (!LOGO_TYPES.includes(file.type)) {
    return Promise.reject(new Error(t('wizard.logoType', 'Use a PNG, JPEG, WebP or SVG image.')));
  }
  if (file.size > LOGO_MAX_BYTES) {
    return Promise.reject(new Error(t('wizard.logoTooBig', 'The logo must be 5 MB or smaller.')));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(t('wizard.logoUnreadable', 'That file could not be read.')));
    reader.readAsDataURL(file);
  });
}

/**
 * Picks the logo. The preview shows it on white, as the app shows it. A file
 * can also be dropped on the tile.
 */
export const LogoField: React.FC<{
  /** The logo to show: the saved one, or one picked and not yet uploaded. */
  src: string | null;
  onPick: (dataUrl: string) => void;
  onRemove: () => void;
  /** Shown above the hint; leave out where a card title already says "Logo". */
  label?: string;
  busy?: boolean;
  /** Removing asks first: the original file may not be at hand to upload again. */
  confirmRemove?: boolean;
}> = ({ src, onPick, onRemove, label, busy, confirmRemove }) => {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setConfirming(false);
    try {
      onPick(await readLogo(file, t));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="flex items-start gap-4">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          pick(e.dataTransfer.files[0]);
        }}
        disabled={busy}
        aria-label={src ? t('wizard.logoReplace', 'Replace') : t('wizard.logoUpload', 'Upload a logo')}
        className={cn(
          'flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-white p-2.5 transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900',
          src ? 'border border-gray-200 dark:border-gray-700' : 'border-2 border-dashed border-gray-300 dark:border-gray-600 dark:bg-gray-800/40',
          dragging && 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40'
        )}
      >
        {src ? (
          <img src={src} alt="" className="h-full w-full object-contain" />
        ) : (
          <Icon name="upload" size={22} className="text-gray-400" />
        )}
      </button>

      <div className="min-w-0 flex-1 space-y-2.5">
        <div className="space-y-0.5">
          {label && <p className="text-sm font-medium text-gray-900 dark:text-gray-100">{label}</p>}
          <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
            {t(
              'wizard.logoHint',
              'PNG, JPEG, WebP or SVG, up to 5 MB. It sits on white, so a logo drawn for a light background works best.'
            )}
          </p>
        </div>

        {confirming ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-gray-700 dark:text-gray-300">{t('wizard.logoRemoveAsk', 'Remove the logo?')}</span>
            <Button
              size="sm"
              variant="destructive"
              loading={busy}
              onClick={() => {
                setConfirming(false);
                onRemove();
              }}
            >
              {t('wizard.logoRemove', 'Remove')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
              {t('wizard.logoKeep', 'Keep it')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon="upload" onClick={() => input.current?.click()} loading={busy}>
              {src ? t('wizard.logoReplace', 'Replace') : t('wizard.logoUpload', 'Upload a logo')}
            </Button>
            {src && (
              <Button
                size="sm"
                variant="ghost"
                icon="trash"
                disabled={busy}
                onClick={() => (confirmRemove ? setConfirming(true) : onRemove())}
              >
                {t('wizard.logoRemove', 'Remove')}
              </Button>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="flex items-start gap-1 text-xs font-medium text-red-600 dark:text-red-400">
            <Icon name="alert" size={13} className="mt-px shrink-0" />
            <span>{error}</span>
          </p>
        )}
        <input
          ref={input}
          type="file"
          accept={LOGO_TYPES.join(',')}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            pick(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
};

// ── Library rules ───────────────────────────────────────────────────────────

/** Currencies offered in the picker; an install already using another keeps it. */
const CURRENCIES = ['XAF', 'XOF', 'CDF', 'NGN', 'GHS', 'KES', 'RWF', 'MAD', 'ZAR', 'EUR', 'USD', 'GBP'];

export interface LoanRuleDraft {
  category: MemberCategory;
  loanDays: string;
  maxLoans: string;
  maxRenewals: string;
}

type LoanRuleField = Exclude<keyof LoanRuleDraft, 'category'>;

/** What the API accepts for each number (it checks the same). */
const LOAN_LIMITS: Record<LoanRuleField, [number, number]> = {
  loanDays: [1, 365],
  maxLoans: [0, 100],
  maxRenewals: [0, 20],
};

/** Used only if the API sent no rule for a category, which it always does. */
const LOAN_FALLBACK = { loanDays: 14, maxLoans: 3, maxRenewals: 1 };

export interface RulesDraft {
  finesEnabled: boolean;
  fineRatePerDay: string;
  currency: string;
  reservationHoldHours: string;
  initialPasswordDays: string;
  loanRules: LoanRuleDraft[];
}

export const toRulesDraft = (i: Institution): RulesDraft => ({
  finesEnabled: i.finesEnabled,
  fineRatePerDay: String(i.fineRatePerDay),
  currency: i.currency,
  reservationHoldHours: String(i.reservationHoldHours),
  initialPasswordDays: String(i.initialPasswordDays ?? 30),
  loanRules: CATEGORIES.map((category) => {
    const rule = i.loanRules?.find((r) => r.category === category) ?? LOAN_FALLBACK;
    return {
      category,
      loanDays: String(rule.loanDays),
      maxLoans: String(rule.maxLoans),
      maxRenewals: String(rule.maxRenewals),
    };
  }),
});

const loanValueBad = (field: LoanRuleField, value: string) => {
  const n = Number(value);
  const [min, max] = LOAN_LIMITS[field];
  return value.trim() === '' || !Number.isInteger(n) || n < min || n > max;
};

export function rulesErrors(d: RulesDraft, t: TFunction) {
  const rate = Number(d.fineRatePerDay);
  const hours = Number(d.reservationHoldHours);
  const passwordDays = Number(d.initialPasswordDays);
  const badLoan = (field: LoanRuleField) => d.loanRules.some((r) => loanValueBad(field, r[field]));
  return {
    loanDays: badLoan('loanDays') ? t('settings.loanDaysInvalid', 'A loan period is 1 to 365 days.') : null,
    maxLoans: badLoan('maxLoans') ? t('settings.maxLoansInvalid', 'Books at once is a whole number from 0 to 100.') : null,
    maxRenewals: badLoan('maxRenewals')
      ? t('settings.maxRenewalsInvalid', 'Renewals is a whole number from 0 to 20.')
      : null,
    // A bad rate only matters while fines are on.
    fineRatePerDay:
      d.finesEnabled && (d.fineRatePerDay.trim() === '' || !Number.isFinite(rate) || rate < 0)
        ? t('settings.rateInvalid', 'Enter an amount of zero or more.')
        : null,
    reservationHoldHours:
      !Number.isInteger(hours) || hours < 1 || hours > 720
        ? t('settings.holdInvalid', 'Enter a whole number of hours between 1 and 720.')
        : null,
    initialPasswordDays:
      d.initialPasswordDays.trim() === '' || !Number.isInteger(passwordDays) || passwordDays < 1 || passwordDays > 365
        ? t('settings.initialPasswordInvalid', 'Enter a whole number of days between 1 and 365.')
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
    initialPasswordDays: Number(d.initialPasswordDays),
    loanRules: d.loanRules.map((r) => ({
      category: r.category,
      loanDays: Number(r.loanDays),
      maxLoans: Number(r.maxLoans),
      maxRenewals: Number(r.maxRenewals),
    })),
  };
}

/**
 * One row per member category: how long a loan lasts, how many books they may
 * hold, how many times they may renew. Stacks into a block per category on a phone.
 */
export const LoanRulesFields: React.FC<{ draft: RulesDraft; onChange: (draft: RulesDraft) => void }> = ({
  draft,
  onChange,
}) => {
  const { t } = useTranslation();
  const errors = rulesErrors(draft, t);
  const messages = [errors.loanDays, errors.maxLoans, errors.maxRenewals].filter(Boolean);
  const columns: Array<{ field: LoanRuleField; label: string; unit?: string }> = [
    { field: 'loanDays', label: t('settings.loanDays', 'Loan period'), unit: t('settings.daysUnit', 'days') },
    { field: 'maxLoans', label: t('settings.maxLoans', 'Books at once') },
    { field: 'maxRenewals', label: t('settings.maxRenewals', 'Renewals') },
  ];
  const grid = 'sm:grid-cols-[minmax(0,1fr)_repeat(3,8rem)]';

  const set = (category: MemberCategory, field: LoanRuleField, value: string) =>
    onChange({
      ...draft,
      loanRules: draft.loanRules.map((r) => (r.category === category ? { ...r, [field]: value } : r)),
    });

  return (
    <div>
      <div
        className={cn('hidden gap-3 pb-2 text-xs font-medium text-gray-500 dark:text-gray-400 sm:grid', grid)}
        aria-hidden="true"
      >
        <span>{t('settings.loanWho', 'Members')}</span>
        {columns.map((c) => (
          <span key={c.field}>{c.label}</span>
        ))}
      </div>
      <div className="space-y-4 sm:space-y-0">
        {draft.loanRules.map((rule) => {
          const who = categoryLabel(t, rule.category, true);
          return (
            <div
              key={rule.category}
              className={cn(
                'grid grid-cols-3 gap-x-3 gap-y-2 sm:items-center sm:border-t sm:border-gray-100 sm:py-2.5 sm:dark:border-gray-800',
                grid
              )}
            >
              <div className="col-span-3 text-sm font-medium text-gray-900 dark:text-white sm:col-span-1">{who}</div>
              {columns.map((c) => (
                <div key={c.field}>
                  <span className="mb-1 block text-xs text-gray-500 dark:text-gray-400 sm:hidden" aria-hidden="true">
                    {c.label}
                  </span>
                  <Input
                    type="number"
                    min={LOAN_LIMITS[c.field][0]}
                    max={LOAN_LIMITS[c.field][1]}
                    step="1"
                    inputMode="numeric"
                    aria-label={`${who}: ${c.label}`}
                    value={rule[c.field]}
                    onChange={(e) => set(rule.category, c.field, e.target.value)}
                    invalid={loanValueBad(c.field, rule[c.field])}
                    trailing={
                      c.unit ? <span className="pr-1 text-xs text-gray-400 dark:text-gray-500">{c.unit}</span> : undefined
                    }
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {messages.length > 0 && (
        <p className="mt-3 flex items-start gap-1 text-xs font-medium text-red-600 dark:text-red-400">
          <Icon name="alert" size={13} className="mt-px shrink-0" />
          <span>{messages.join(' ')}</span>
        </p>
      )}
    </div>
  );
};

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

/** How long a password set by the library works if the member never changes it. */
export const InitialPasswordField: React.FC<{ draft: RulesDraft; onChange: (draft: RulesDraft) => void }> = ({
  draft,
  onChange,
}) => {
  const { t } = useTranslation();
  const error = rulesErrors(draft, t).initialPasswordDays;
  return (
    <Input
      type="number"
      min="1"
      max="365"
      step="1"
      inputMode="numeric"
      label={t('settings.initialPasswordLabel', 'An unchanged first password works for (days)')}
      value={draft.initialPasswordDays}
      onChange={(e) => onChange({ ...draft, initialPasswordDays: e.target.value })}
      error={error}
      hint={
        error
          ? undefined
          : t(
              'settings.initialPasswordHint',
              'Members change it at their first sign-in. If they never do, it stops working after this many days.'
            )
      }
      wrapperClassName="sm:max-w-md"
    />
  );
};
