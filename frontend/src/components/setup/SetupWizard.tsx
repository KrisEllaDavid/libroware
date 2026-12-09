import React, { useState } from 'react';
import { useMutation } from '@apollo/client';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { COMPLETE_SETUP, VERIFY_SETUP_CODE } from '../../graphql/mutations';
import { useAuth } from '../../context/AuthContext';
import { rememberInstitution, useInstitution, useUploadLogo } from '../../context/InstitutionContext';
import { useToast } from '../../context/ToastContext';
import type { Institution, User } from '../../types';
import StructureEditor from '../academic/StructureEditor';
import {
  EMPTY_STRUCTURE,
  type StructureDraft,
  structureErrors,
  structureInput,
  structureSummary,
} from '../academic/structure';
import { categoryLabel, loanRuleSummary } from '../members/memberFields';
import { Alert, Button, Card, CardBody, CardFooter, Icon, Input, SectionLabel, cn } from '../ui';
import {
  FineRulesFields,
  HoldHoursField,
  LoanRulesFields,
  LogoField,
  ProfileFields,
  hasErrors,
  profileErrors,
  profileInput,
  rulesErrors,
  rulesInput,
  toProfileDraft,
  toRulesDraft,
} from '../settings/forms';

type Step = 'code' | 'profile' | 'rules' | 'structure' | 'admin' | 'review';

interface AdminDraft {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  confirm: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

interface SetupResult {
  completeSetup: { institution: Institution; auth: { token: string; user: User } | null };
}

/**
 * First-run setup. On a fresh install nobody can sign in yet, so the wizard
 * asks for the setup code the installer printed and creates the first
 * administrator. On an install upgraded from a version without it, an
 * administrator who is already signed in fills in the rest.
 */
const SetupWizard: React.FC<{ needsAdmin: boolean }> = ({ needsAdmin }) => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { login, user, logout } = useAuth();
  const { institution } = useInstitution();
  const { addToast } = useToast();

  const steps: Step[] = needsAdmin
    ? ['code', 'profile', 'rules', 'structure', 'admin', 'review']
    : ['profile', 'rules', 'structure', 'review'];
  const [step, setStep] = useState<Step>(steps[0]);
  const index = steps.indexOf(step);

  const [code, setCode] = useState('');
  const [profile, setProfile] = useState(() => toProfileDraft(institution!));
  const [rules, setRules] = useState(() => toRulesDraft(institution!));
  // Optional: an empty structure is simply not sent.
  const [structure, setStructure] = useState<StructureDraft>(EMPTY_STRUCTURE);
  const structureEmpty = structure.units.length === 0 && structure.levels.length === 0;
  // A data URL, uploaded once setup is complete (only an administrator may).
  const [logo, setLogo] = useState<string | null>(null);
  const [admin, setAdmin] = useState<AdminDraft>({ firstName: '', lastName: '', email: '', password: '', confirm: '' });
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // errorPolicy "none": a refused code or setup must reject, not resolve with
  // errors as the app-wide default would.
  const [verifyCode, { loading: verifying }] = useMutation(VERIFY_SETUP_CODE, { errorPolicy: 'none' });
  const [completeSetup, { loading: finishing }] = useMutation<SetupResult>(COMPLETE_SETUP, {
    errorPolicy: 'none',
    update: (cache, { data }) => rememberInstitution(cache, data?.completeSetup.institution),
  });
  const [uploadLogo, { loading: uploading }] = useUploadLogo();
  const busy = finishing || uploading;

  const adminErrors = {
    firstName: admin.firstName.trim() ? null : t('wizard.required', 'Required.'),
    lastName: admin.lastName.trim() ? null : t('wizard.required', 'Required.'),
    email: EMAIL.test(admin.email.trim()) ? null : t('wizard.emailInvalid', 'Enter a valid email address.'),
    password:
      admin.password.length >= MIN_PASSWORD
        ? null
        : t('wizard.passwordShort', { count: MIN_PASSWORD, defaultValue: `At least ${MIN_PASSWORD} characters.` }),
    confirm: admin.confirm === admin.password ? null : t('wizard.passwordMismatch', 'The passwords differ.'),
  };

  const go = (to: Step) => {
    setShowErrors(false);
    setError(null);
    setStep(to);
    window.scrollTo({ top: 0 });
  };
  const back = () => go(steps[index - 1]);

  const next = async () => {
    setError(null);
    if (step === 'code') {
      try {
        await verifyCode({ variables: { code } });
        go('profile');
      } catch (e) {
        setError((e as Error).message);
      }
      return;
    }
    const invalid =
      (step === 'profile' && hasErrors(profileErrors(profile, t))) ||
      (step === 'rules' && hasErrors(rulesErrors(rules, t))) ||
      (step === 'structure' && structureErrors(structure, t).any) ||
      (step === 'admin' && hasErrors(adminErrors));
    if (invalid) {
      setShowErrors(true);
      return;
    }
    go(steps[index + 1]);
  };

  const finish = async () => {
    setError(null);
    try {
      const { data } = await completeSetup({
        variables: {
          input: {
            ...(needsAdmin && {
              setupCode: code,
              admin: {
                firstName: admin.firstName.trim(),
                lastName: admin.lastName.trim(),
                email: admin.email.trim(),
                password: admin.password,
              },
            }),
            profile: profileInput(profile),
            rules: rulesInput(rules),
            ...(!structureEmpty && { structure: structureInput(structure) }),
          },
        },
      });
      const auth = data?.completeSetup.auth;
      if (auth) login(auth.token, auth.user);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    // Setup is done whatever happens to the logo; it can be added in Settings.
    if (logo) {
      try {
        await uploadLogo({ variables: { imageData: logo } });
      } catch (e) {
        addToast(
          t('wizard.logoFailed', {
            message: (e as Error).message,
            defaultValue: `The logo was not saved (${(e as Error).message}). You can add it in Settings.`,
          }),
          'error',
          8000
        );
      }
    }
    navigate('/admin?tab=home', { replace: true });
  };

  const toggleLang = () => {
    const nextLang = i18n.language === 'en' ? 'fr' : 'en';
    i18n.changeLanguage(nextLang);
    localStorage.setItem('libroware_lang', nextLang);
  };

  const label: Record<Step, string> = {
    code: t('wizard.steps.code', 'Setup code'),
    profile: t('wizard.steps.profile', 'Institution'),
    rules: t('wizard.steps.rules', 'Library rules'),
    structure: t('wizard.steps.structure', 'Structure'),
    admin: t('wizard.steps.admin', 'Administrator'),
    review: t('wizard.steps.review', 'Review'),
  };

  const typeLabel = t(`wizard.types.${profile.type}`, profile.type);
  const fineSummary = rules.finesEnabled
    ? t('wizard.reviewFines', {
        amount: formatAmount(Number(rules.fineRatePerDay), rules.currency, i18n.language),
        defaultValue: `${formatAmount(Number(rules.fineRatePerDay), rules.currency, i18n.language)} per day late`,
      })
    : t('wizard.reviewNoFines', 'No fines');

  return (
    <div className="min-h-dvh bg-gray-50 dark:bg-gray-950">
      <header className="flex items-center justify-between px-6 py-6 sm:px-10">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <Icon name="books" size={20} />
          </span>
          <span className="font-display text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
            {t('app.name', 'Libroware')}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!needsAdmin && user && (
            <Button size="sm" variant="ghost" onClick={logout}>
              {t('wizard.signOut', 'Sign out')}
            </Button>
          )}
          <button
            type="button"
            onClick={toggleLang}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-semibold text-gray-600 transition-all duration-200 ease-soft hover:border-gray-300 hover:bg-gray-50 active:scale-95 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            <Icon name="globe" size={14} />
            {t('lang.switch')}
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl px-4 pb-16 sm:px-6">
        <h1 className="font-display text-[1.75rem] font-semibold tracking-tight text-gray-900 dark:text-white sm:text-3xl">
          {t('wizard.title', 'Set up your library')}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-500 dark:text-gray-400">
          {needsAdmin
            ? t('wizard.subtitleFresh', 'A few questions, then this server is ready for your library. Everything can be changed later in Settings.')
            : t('wizard.subtitleUpgrade', 'This server was updated. Tell it about your institution; everything can be changed later in Settings.')}
        </p>

        {/* Progress: where you are, and how far there is to go. */}
        <ol className="mt-8 flex items-center gap-2" aria-label={t('wizard.progress', 'Progress')}>
          {steps.map((s, i) => (
            <li key={s} className="flex flex-1 flex-col gap-1.5" aria-current={s === step ? 'step' : undefined}>
              <span
                className={cn(
                  'h-1.5 rounded-full transition-colors duration-300',
                  i <= index ? 'bg-emerald-600' : 'bg-gray-200 dark:bg-gray-800'
                )}
              />
              <span
                className={cn(
                  'hidden text-xs font-medium sm:block',
                  s === step ? 'text-gray-900 dark:text-white' : 'text-gray-400 dark:text-gray-500'
                )}
              >
                {label[s]}
              </span>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-xs text-gray-500 sm:hidden">
          {t('wizard.stepOf', { n: index + 1, total: steps.length, defaultValue: `Step ${index + 1} of ${steps.length}` })}
          {' · '}
          {label[step]}
        </p>

        <Card className="mt-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (step === 'review') finish();
              else next();
            }}
            noValidate
          >
            <CardBody className="space-y-5">
              {error && <Alert tone="danger">{error}</Alert>}

              {step === 'code' && (
                <>
                  <p className="text-sm leading-relaxed text-gray-600 dark:text-gray-300">
                    {t(
                      'wizard.codeIntro',
                      'The installer printed a setup code when it finished. It proves you are the person who installed this server. It is also saved as SETUP_CODE in the .env file of the installation folder.'
                    )}
                  </p>
                  <Input
                    label={t('wizard.code', 'Setup code')}
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                    placeholder="ABCD-2345"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    icon="lock"
                    autoFocus
                    required
                  />
                </>
              )}

              {step === 'profile' && (
                <>
                  <ProfileFields draft={profile} onChange={setProfile} showErrors={showErrors} />
                  <div className="border-t border-gray-100 pt-5 dark:border-gray-800">
                    <LogoField
                      label={t('wizard.logo', 'Logo')}
                      src={logo}
                      onPick={setLogo}
                      onRemove={() => setLogo(null)}
                    />
                  </div>
                </>
              )}

              {step === 'rules' && (
                <>
                  <section className="space-y-3">
                    <SectionLabel>{t('settings.loansTitle', 'Loans')}</SectionLabel>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      {t(
                        'wizard.loansIntro',
                        'How long each group keeps a book, how many they may hold, and how many times they may renew. You can change these later in Settings.'
                      )}
                    </p>
                    <LoanRulesFields draft={rules} onChange={setRules} />
                  </section>
                  <section className="space-y-3 border-t border-gray-100 pt-5 dark:border-gray-800">
                    <SectionLabel>{t('settings.finesTitle', 'Late fines')}</SectionLabel>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      {t(
                        'wizard.finesIntro',
                        'Many libraries charge nothing for late returns. If yours does, set the amount here.'
                      )}
                    </p>
                    <FineRulesFields draft={rules} onChange={setRules} />
                  </section>
                  <section className="space-y-3 border-t border-gray-100 pt-5 dark:border-gray-800">
                    <SectionLabel>{t('settings.reservationsTitle', 'Reservations')}</SectionLabel>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      {t(
                        'settings.reservationsDescription',
                        'When a reserved book comes back, it is held for the first member waiting for it.'
                      )}
                    </p>
                    <HoldHoursField draft={rules} onChange={setRules} />
                  </section>
                </>
              )}

              {step === 'structure' && (
                <>
                  <p className="text-sm leading-relaxed text-gray-600 dark:text-gray-300">
                    {t(
                      'wizard.structureIntro',
                      'Optional. Your faculties, departments, programmes and levels let you file each member under them, and count loans by faculty. Skip this if you prefer: it can be filled in later in Settings.'
                    )}
                  </p>
                  <StructureEditor draft={structure} onChange={setStructure} />
                </>
              )}

              {step === 'admin' && (
                <>
                  <p className="text-sm leading-relaxed text-gray-600 dark:text-gray-300">
                    {t(
                      'wizard.adminIntro',
                      'The first administrator account. It can create librarians and other administrators afterwards.'
                    )}
                  </p>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Input
                      label={t('wizard.firstName', 'First name')}
                      autoComplete="given-name"
                      value={admin.firstName}
                      onChange={(e) => setAdmin({ ...admin, firstName: e.target.value })}
                      error={showErrors ? adminErrors.firstName : null}
                    />
                    <Input
                      label={t('wizard.lastName', 'Last name')}
                      autoComplete="family-name"
                      value={admin.lastName}
                      onChange={(e) => setAdmin({ ...admin, lastName: e.target.value })}
                      error={showErrors ? adminErrors.lastName : null}
                    />
                  </div>
                  <Input
                    type="email"
                    inputMode="email"
                    autoCapitalize="none"
                    autoComplete="email"
                    label={t('auth.email', 'Email')}
                    icon="mail"
                    value={admin.email}
                    onChange={(e) => setAdmin({ ...admin, email: e.target.value })}
                    error={showErrors ? adminErrors.email : null}
                  />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Input
                      type="password"
                      autoComplete="new-password"
                      label={t('auth.password', 'Password')}
                      icon="lock"
                      value={admin.password}
                      onChange={(e) => setAdmin({ ...admin, password: e.target.value })}
                      error={showErrors ? adminErrors.password : null}
                      hint={t('wizard.passwordShort', { count: MIN_PASSWORD, defaultValue: `At least ${MIN_PASSWORD} characters.` })}
                    />
                    <Input
                      type="password"
                      autoComplete="new-password"
                      label={t('wizard.confirmPassword', 'Password again')}
                      icon="lock"
                      value={admin.confirm}
                      onChange={(e) => setAdmin({ ...admin, confirm: e.target.value })}
                      error={showErrors ? adminErrors.confirm : null}
                    />
                  </div>
                </>
              )}

              {step === 'review' && (
                <dl className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
                  <ReviewRow label={t('wizard.name', 'Full name')} onEdit={() => go('profile')}>
                    {profile.name.trim()}
                    {profile.shortName.trim() && <span className="text-gray-500"> · {profile.shortName.trim()}</span>}
                    <span className="block text-xs text-gray-500">{typeLabel}</span>
                  </ReviewRow>
                  <ReviewRow label={t('wizard.logo', 'Logo')} onEdit={() => go('profile')}>
                    {logo ? (
                      <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-gray-200 bg-white p-1.5 dark:border-gray-700">
                        <img src={logo} alt="" className="h-full w-full object-contain" />
                      </span>
                    ) : (
                      <span className="text-gray-500">{t('wizard.noLogo', 'None yet')}</span>
                    )}
                  </ReviewRow>
                  <ReviewRow label={t('wizard.colours', 'Colours')} onEdit={() => go('profile')}>
                    <span className="inline-flex items-center gap-2">
                      <Swatch colour={profile.primaryColor} />
                      <Swatch colour={profile.accentColor} />
                    </span>
                  </ReviewRow>
                  <ReviewRow label={t('wizard.language', 'Default language')} onEdit={() => go('profile')}>
                    {profile.defaultLanguage === 'fr' ? 'Français' : 'English'}
                  </ReviewRow>
                  <ReviewRow label={t('settings.loansTitle', 'Loans')} onEdit={() => go('rules')}>
                    <ul className="space-y-0.5">
                      {rules.loanRules.map((r) => (
                        <li key={r.category}>
                          <span className="font-medium">{categoryLabel(t, r.category, true)}</span>
                          {' · '}
                          {loanRuleSummary(t, Number(r.loanDays), Number(r.maxLoans), Number(r.maxRenewals))}
                        </li>
                      ))}
                    </ul>
                  </ReviewRow>
                  <ReviewRow label={t('settings.finesTitle', 'Late fines')} onEdit={() => go('rules')}>
                    {fineSummary}
                  </ReviewRow>
                  <ReviewRow label={t('settings.reservationsTitle', 'Reservations')} onEdit={() => go('rules')}>
                    {t('wizard.reviewHold', {
                      hours: rules.reservationHoldHours,
                      defaultValue: `Held ${rules.reservationHoldHours} hours for pickup`,
                    })}
                  </ReviewRow>
                  <ReviewRow label={t('structure.title', 'Academic structure')} onEdit={() => go('structure')}>
                    {structureSummary(t, structure) ?? (
                      <span className="text-gray-500 dark:text-gray-400">
                        {t('wizard.reviewNoStructure', 'Not now: it can be added in Settings')}
                      </span>
                    )}
                  </ReviewRow>
                  {needsAdmin && (
                    <ReviewRow label={t('wizard.steps.admin', 'Administrator')} onEdit={() => go('admin')}>
                      {admin.firstName.trim()} {admin.lastName.trim()}
                      <span className="block text-xs text-gray-500">{admin.email.trim()}</span>
                    </ReviewRow>
                  )}
                </dl>
              )}
            </CardBody>

            <CardFooter className="justify-between">
              {index > 0 ? (
                <Button type="button" icon="arrowLeft" onClick={back} disabled={busy}>
                  {t('wizard.back', 'Back')}
                </Button>
              ) : (
                <span />
              )}
              {step === 'review' ? (
                <Button type="submit" variant="primary" icon="check" loading={busy}>
                  {t('wizard.finish', 'Finish setup')}
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="primary"
                  iconAfter="arrowRight"
                  loading={verifying}
                  disabled={step === 'code' && code.trim().length < 4}
                >
                  {step === 'structure' && structureEmpty ? t('wizard.skip', 'Skip for now') : t('wizard.next', 'Continue')}
                </Button>
              )}
            </CardFooter>
          </form>
        </Card>
      </main>
    </div>
  );
};

function formatAmount(amount: number, currency: string, language: string): string {
  try {
    return new Intl.NumberFormat(language, { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

const ReviewRow: React.FC<{ label: string; onEdit: () => void; children: React.ReactNode }> = ({
  label,
  onEdit,
  children,
}) => {
  const { t } = useTranslation();
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <dt className="text-xs font-medium text-gray-500 dark:text-gray-400">{label}</dt>
        <dd className="mt-0.5 break-words text-gray-900 dark:text-white">{children}</dd>
      </div>
      <Button type="button" size="sm" variant="ghost" onClick={onEdit}>
        {t('wizard.edit', 'Change')}
      </Button>
    </div>
  );
};

const Swatch: React.FC<{ colour: string }> = ({ colour }) => (
  <span className="inline-flex items-center gap-1.5 font-mono text-xs">
    <span className="h-4 w-4 rounded border border-gray-200 dark:border-gray-700" style={{ backgroundColor: colour }} />
    {colour}
  </span>
);

export default SetupWizard;
