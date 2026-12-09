import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { assetUrl } from '../../config/api';
import {
  useInstitution,
  useRemoveLogo,
  useUpdateInstitutionProfile,
  useUpdateLibraryRules,
  useUploadLogo,
} from '../../context/InstitutionContext';
import { useToast } from '../../context/ToastContext';
import { Button, Card, CardBody, CardFooter, CardHeader, PageHeader, SectionLabel, Skeleton } from '../ui';
import {
  FineRulesFields,
  HoldHoursField,
  LoanRulesFields,
  LogoField,
  type ProfileDraft,
  ProfileFields,
  type RulesDraft,
  hasErrors,
  profileErrors,
  profileInput,
  rulesErrors,
  rulesInput,
  toProfileDraft,
  toRulesDraft,
} from './forms';

const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

/** Admin → Settings: who the institution is, and how its library runs. */
const SettingsPage: React.FC = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { institution } = useInstitution();
  const [saveProfile, { loading: savingProfile }] = useUpdateInstitutionProfile();
  const [saveRules, { loading: savingRules }] = useUpdateLibraryRules();
  const [uploadLogo, { loading: uploadingLogo }] = useUploadLogo();
  const [removeLogo, { loading: removingLogo }] = useRemoveLogo();
  const [profile, setProfile] = useState<ProfileDraft | null>(null);
  const [rules, setRules] = useState<RulesDraft | null>(null);
  const [showProfileErrors, setShowProfileErrors] = useState(false);

  // Start from the saved settings, and again after each save.
  useEffect(() => {
    if (!institution) return;
    setProfile(toProfileDraft(institution));
    setRules(toRulesDraft(institution));
  }, [institution]);

  if (!institution || !profile || !rules) {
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

  const profileDirty = !same(profile, toProfileDraft(institution));
  const rulesDirty = !same(rules, toRulesDraft(institution));

  const run = async (save: () => Promise<unknown>, done = t('settings.saved', 'Settings saved')) => {
    try {
      await save();
      addToast(done, 'success');
    } catch (e) {
      addToast((e as Error).message, 'error');
    }
  };

  const onSaveProfile = () => {
    if (hasErrors(profileErrors(profile, t))) {
      setShowProfileErrors(true);
      return;
    }
    run(() => saveProfile({ variables: { input: profileInput(profile) } }));
  };

  const onSaveRules = () => run(() => saveRules({ variables: { input: rulesInput(rules) } }));

  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="settings"
        eyebrow={t('settings.eyebrow', 'Administration')}
        title={t('settings.title', 'Settings')}
        description={t('settings.subtitle', 'Your institution, and how its library runs.')}
      />

      <Card>
        <CardHeader
          title={t('settings.institutionTitle', 'Institution')}
          description={t('settings.institutionDescription', 'The name, contact details and colours people see.')}
        />
        <CardBody>
          <ProfileFields draft={profile} onChange={setProfile} showErrors={showProfileErrors} />
        </CardBody>
        <SaveBar
          dirty={profileDirty}
          saving={savingProfile}
          onReset={() => {
            setProfile(toProfileDraft(institution));
            setShowProfileErrors(false);
          }}
          onSave={onSaveProfile}
        />
      </Card>

      <Card>
        <CardHeader
          title={t('wizard.logo', 'Logo')}
          description={t(
            'settings.logoDescription',
            'Shown beside Libroware in the header and on the sign-in page. Saved as soon as you choose it.'
          )}
        />
        <CardBody>
          <LogoField
            src={institution.logoUrl ? assetUrl(institution.logoUrl) : null}
            busy={uploadingLogo || removingLogo}
            confirmRemove
            onPick={(imageData) =>
              run(() => uploadLogo({ variables: { imageData } }), t('settings.logoSaved', 'Logo updated'))
            }
            onRemove={() => run(() => removeLogo(), t('settings.logoRemoved', 'Logo removed'))}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={t('settings.rulesTitle', 'Library rules')}
          description={t('settings.rulesDescription', 'Loans, late fines and reservations.')}
        />
        <CardBody className="space-y-6">
          <section className="space-y-3">
            <SectionLabel>{t('settings.loansTitle', 'Loans')}</SectionLabel>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t(
                'settings.loansDescription',
                'Books at once counts requests still waiting for approval. A renewal gives another loan period: members renew from their loans while nobody is waiting for the book, and the desk can extend any loan. Set books at once to 0 to close borrowing to a group.'
              )}
            </p>
            <LoanRulesFields draft={rules} onChange={setRules} />
          </section>
          <section className="space-y-3 border-t border-gray-100 pt-6 dark:border-gray-800">
            <SectionLabel>{t('settings.finesTitle', 'Late fines')}</SectionLabel>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t(
                'settings.finesDescription',
                'Charge members for each day a book comes back late. When this is off, nothing about fines appears anywhere in the app.'
              )}
            </p>
            <FineRulesFields draft={rules} onChange={setRules} />
          </section>
          <section className="space-y-3 border-t border-gray-100 pt-6 dark:border-gray-800">
            <SectionLabel>{t('settings.reservationsTitle', 'Reservations')}</SectionLabel>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t(
                'settings.reservationsDescription',
                'When a reserved book comes back, it is held for the first member waiting for it.'
              )}
            </p>
            <HoldHoursField draft={rules} onChange={setRules} />
          </section>
        </CardBody>
        <SaveBar
          dirty={rulesDirty}
          saving={savingRules}
          disabled={hasErrors(rulesErrors(rules, t))}
          onReset={() => setRules(toRulesDraft(institution))}
          onSave={onSaveRules}
        />
      </Card>
    </div>
  );
};

const SaveBar: React.FC<{
  dirty: boolean;
  saving: boolean;
  disabled?: boolean;
  onReset: () => void;
  onSave: () => void;
}> = ({ dirty, saving, disabled, onReset, onSave }) => {
  const { t } = useTranslation();
  return (
    <CardFooter className="justify-end gap-2">
      <Button onClick={onReset} disabled={!dirty || saving}>
        {t('common.cancel', 'Cancel')}
      </Button>
      <Button variant="primary" icon="check" onClick={onSave} disabled={!dirty || disabled} loading={saving}>
        {t('settings.save', 'Save')}
      </Button>
    </CardFooter>
  );
};

export default SettingsPage;
