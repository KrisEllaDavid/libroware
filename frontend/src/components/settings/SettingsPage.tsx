import React, { type Dispatch, type SetStateAction, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client';
import { useTranslation } from 'react-i18next';
import { assetUrl } from '../../config/api';
import { SAVE_ACADEMIC_STRUCTURE } from '../../graphql/mutations';
import { GET_ACADEMIC_STRUCTURE } from '../../graphql/queries';
import type { AcademicStructure } from '../../types';
import StructureEditor from '../academic/StructureEditor';
import StorageCard from './StorageCard';
import {
  type StructureDraft,
  sameStructure,
  structureErrors,
  structureInput,
  toStructureDraft,
} from '../academic/structure';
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
  InitialPasswordField,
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

/**
 * An editable copy of saved settings. It follows them when they change (a
 * save, another admin's save, a live refetch), unless it holds edits that are
 * not saved yet: those are never overwritten.
 */
function useFollowingDraft<T>(
  saved: T | null,
  equal: (a: T, b: T) => boolean
): [T | null, Dispatch<SetStateAction<T | null>>] {
  const [draft, setDraft] = useState<T | null>(saved);
  const shown = useRef<T | null>(saved);
  useEffect(() => {
    const before = shown.current;
    shown.current = saved;
    if (saved === null) return;
    setDraft((current) => (current === null || before === null || equal(current, before) ? saved : current));
    // `equal` is a plain comparison; following `saved` is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  return [draft, setDraft];
}

/** Admin → Settings: who the institution is, and how its library runs. */
const SettingsPage: React.FC = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { institution } = useInstitution();
  const [saveProfile, { loading: savingProfile }] = useUpdateInstitutionProfile();
  const [saveRules, { loading: savingRules }] = useUpdateLibraryRules();
  const [uploadLogo, { loading: uploadingLogo }] = useUploadLogo();
  const [removeLogo, { loading: removingLogo }] = useRemoveLogo();
  const savedProfile = useMemo(() => (institution ? toProfileDraft(institution) : null), [institution]);
  const savedRules = useMemo(() => (institution ? toRulesDraft(institution) : null), [institution]);
  const [profile, setProfile] = useFollowingDraft<ProfileDraft>(savedProfile, same);
  const [rules, setRules] = useFollowingDraft<RulesDraft>(savedRules, same);
  const [showProfileErrors, setShowProfileErrors] = useState(false);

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
    run(async () => {
      const { data } = await saveProfile({ variables: { input: profileInput(profile) } });
      // As the server stored it (trimmed, normalised): no longer an unsaved edit.
      if (data) setProfile(toProfileDraft(data.updateInstitutionProfile));
    });
  };

  const onSaveRules = () =>
    run(async () => {
      const { data } = await saveRules({ variables: { input: rulesInput(rules) } });
      if (data) setRules(toRulesDraft(data.updateLibraryRules));
    });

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
          description={t('settings.rulesDescription', 'Loans, late fines, reservations and first passwords.')}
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
          <section className="space-y-3 border-t border-gray-100 pt-6 dark:border-gray-800">
            <SectionLabel>{t('settings.accountsTitle', 'Accounts')}</SectionLabel>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {t(
                'settings.accountsDescription',
                'Passwords the library sets, when it adds members or gives someone a new password.'
              )}
            </p>
            <InitialPasswordField draft={rules} onChange={setRules} />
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

      <AcademicStructureCard />

      <StorageCard />
    </div>
  );
};

/** Faculties, departments, programmes and levels: edited as a draft, saved in one go. */
const AcademicStructureCard: React.FC = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { data, error } = useQuery<{ academicStructure: AcademicStructure }>(GET_ACADEMIC_STRUCTURE);
  const [save, { loading: saving }] = useMutation<{ saveAcademicStructure: AcademicStructure }>(SAVE_ACADEMIC_STRUCTURE, {
    errorPolicy: 'none',
    // Member forms read the same query: give them the new structure at once.
    update: (cache, { data: saved }) => {
      if (saved) cache.writeQuery({ query: GET_ACADEMIC_STRUCTURE, data: { academicStructure: saved.saveAcademicStructure } });
    },
  });
  const saved = useMemo(() => toStructureDraft(data?.academicStructure), [data]);
  // Member counts change as members are added: the draft follows them, but
  // never over unsaved edits.
  const [draft, setDraft] = useFollowingDraft<StructureDraft>(data ? saved : null, sameStructure);

  const onSave = async () => {
    if (!draft) return;
    try {
      const { data: result } = await save({ variables: { input: structureInput(draft) } });
      // New faculties get their ids from the server: start again from what it stored.
      if (result) setDraft(toStructureDraft(result.saveAcademicStructure));
      addToast(t('structure.saved', 'Academic structure saved'), 'success');
    } catch (e) {
      addToast((e as Error).message, 'error');
    }
  };

  return (
    <Card>
      <CardHeader
        title={t('structure.title', 'Academic structure')}
        description={t(
          'structure.description',
          'Faculties, departments, programmes and levels. Members are filed under them, so imports and reports can use them.'
        )}
      />
      <CardBody>
        {draft ? (
          <StructureEditor draft={draft} onChange={setDraft} />
        ) : error ? (
          <p className="text-sm text-red-600 dark:text-red-400">{error.message}</p>
        ) : (
          <div className="space-y-3">
            <Skeleton className="h-5 w-56" />
            <Skeleton className="h-10 w-full" />
          </div>
        )}
      </CardBody>
      {draft && (
        <SaveBar
          dirty={!sameStructure(draft, saved)}
          saving={saving}
          disabled={structureErrors(draft, t).any}
          onReset={() => setDraft(saved)}
          onSave={onSave}
        />
      )}
    </Card>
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
