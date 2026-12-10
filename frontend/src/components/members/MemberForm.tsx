import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { CREATE_USER, UPDATE_USER, UPLOAD_PROFILE_PICTURE } from '../../graphql/mutations';
import { GET_ACADEMIC_STRUCTURE, GET_MEMBER_FIELD_VALUES } from '../../graphql/queries';
import { useAuth } from '../../context/AuthContext';
import { useInstitution } from '../../context/InstitutionContext';
import { useToast } from '../../context/ToastContext';
import type { AcademicStructure, Gender, MemberCategory, Role, User } from '../../types';
import { treeOrder } from '../academic/structure';
import Modal from '../Modal';
import { Alert, Avatar, Button, Checkbox, Icon, Input, SectionLabel, Segmented, Select } from '../ui';
import {
  CATEGORIES,
  CATEGORY_FIELDS,
  type CategoryField,
  NEARBY_COUNTRIES,
  SUGGESTED,
  categoryLabel,
  countriesByName,
  fieldLabel,
  fieldPlaceholder,
  genderLabel,
} from './memberFields';

// ── Draft ───────────────────────────────────────────────────────────────────

interface MemberDraft {
  category: MemberCategory;
  firstName: string;
  lastName: string;
  gender: Gender | '';
  nationality: string;
  email: string;
  phone: string;
  matricule: string;
  level: string;
  fieldOfStudy: string;
  department: string;
  position: string;
  organisation: string;
  idNumber: string;
  /** A unit or level of the academic structure, OTHER for free text, '' for none. */
  unitId: string;
  levelId: string;
  role: Role;
  password: string;
  requiresPasswordChange: boolean;
}

const toDraft = (user: User | null): MemberDraft => ({
  category: user?.category ?? 'STUDENT',
  firstName: user?.firstName ?? '',
  lastName: user?.lastName ?? '',
  gender: user?.gender ?? '',
  nationality: user?.nationality ?? (user ? '' : 'CM'),
  email: user?.email ?? '',
  phone: user?.phone ?? '',
  matricule: user?.matricule ?? '',
  level: user?.level ?? '',
  fieldOfStudy: user?.fieldOfStudy ?? '',
  department: user?.department ?? '',
  position: user?.position ?? '',
  organisation: user?.organisation ?? '',
  idNumber: user?.idNumber ?? '',
  unitId: user?.unit?.id ?? (user?.fieldOfStudy || user?.department ? OTHER : ''),
  levelId: user?.academicLevel?.id ?? (user?.level ? OTHER : ''),
  role: user?.role ?? 'USER',
  password: '',
  requiresPasswordChange: user ? !!user.requiresPasswordChange : true,
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
/** "Not in the list": the free-text field is used instead of a link. */
const OTHER = '__other';

/** Whether this category records a matricule, which the person can sign in with. */
const hasMatriculeField = (category: MemberCategory) => CATEGORY_FIELDS[category].includes('matricule');

function draftErrors(d: MemberDraft, creating: boolean, legacyStudent: boolean, t: TFunction) {
  const required = t('wizard.required', 'Required.');
  const digits = d.phone.replace(/\D/g, '').length;
  const email = d.email.trim();
  // They sign in with one or the other, so at least one is needed.
  const matricule = hasMatriculeField(d.category) && !!d.matricule.trim();
  return {
    firstName: d.firstName.trim() ? null : required,
    lastName: d.lastName.trim() ? null : required,
    email: email
      ? EMAIL.test(email)
        ? null
        : t('wizard.emailInvalid', 'Enter a valid email address.')
      : matricule
        ? null
        : t('members.emailOrMatriculeRequired', 'Enter an email or a matricule: they sign in with one of them.'),
    phone:
      !d.phone.trim() || (/^\+?[\d\s().-]+$/.test(d.phone.trim()) && digits >= 6 && digits <= 16)
        ? null
        : t('members.phoneInvalid', 'Digits only, with + in front for an international number.'),
    matricule:
      d.category === 'STUDENT' && !d.matricule.trim() && !legacyStudent
        ? t('members.matriculeRequired', 'A student needs a matricule.')
        : d.matricule.trim() && !/^[A-Z0-9][A-Z0-9._/-]{0,39}$/i.test(d.matricule.replace(/\s+/g, ''))
          ? t('members.matriculeInvalid', 'Letters, digits and . _ / - only.')
          : null,
    password:
      (creating || d.password) && d.password.length < MIN_PASSWORD
        ? t('wizard.passwordShort', { count: MIN_PASSWORD, defaultValue: `At least ${MIN_PASSWORD} characters.` })
        : null,
  };
}

/** The API input: record fields always (blank clears), account fields as allowed. */
function toInput(
  d: MemberDraft,
  opts: { creating: boolean; canSetRole: boolean; isSelf: boolean; hasUnits: boolean; hasLevels: boolean }
) {
  const blank = (v: string) => (v.trim() ? v.trim() : null);
  const input: Record<string, unknown> = {
    category: d.category,
    firstName: d.firstName.trim(),
    lastName: d.lastName.trim(),
    email: blank(d.email),
    gender: d.gender || null,
    nationality: d.nationality || null,
    phone: blank(d.phone),
  };
  for (const field of CATEGORY_FIELDS[d.category]) input[field] = blank(d[field]);
  // A link to the academic structure replaces the free text it stands for.
  if (opts.hasUnits && d.category !== 'VISITOR') {
    input.unitId = d.unitId && d.unitId !== OTHER ? d.unitId : null;
    if (d.unitId !== OTHER) input[d.category === 'STUDENT' ? 'fieldOfStudy' : 'department'] = null;
  }
  if (opts.hasLevels && d.category === 'STUDENT') {
    input.levelId = d.levelId && d.levelId !== OTHER ? d.levelId : null;
    if (d.levelId !== OTHER) input.level = null;
  }
  if (opts.canSetRole) input.role = d.role;
  if (d.password) input.password = d.password;
  if (!opts.isSelf) input.requiresPasswordChange = d.requiresPasswordChange;
  return input;
}

// ── Photo ───────────────────────────────────────────────────────────────────

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

function readPhoto(file: File, t: TFunction): Promise<string> {
  if (!PHOTO_TYPES.includes(file.type)) {
    return Promise.reject(new Error(t('members.photoType', 'Use a JPEG, PNG or WebP photo.')));
  }
  if (file.size > 5 * 1024 * 1024) {
    return Promise.reject(new Error(t('members.photoTooBig', 'The photo must be 5 MB or smaller.')));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(t('wizard.logoUnreadable', 'That file could not be read.')));
    reader.readAsDataURL(file);
  });
}

// ── Suggestions ─────────────────────────────────────────────────────────────

/** A text input that offers the values already used for this field. */
const SuggestInput: React.FC<React.ComponentProps<typeof Input> & { field: CategoryField }> = ({ field, ...props }) => {
  const id = useId();
  const apiField = SUGGESTED[field];
  const { data } = useQuery<{ memberFieldValues: string[] }>(GET_MEMBER_FIELD_VALUES, {
    variables: { field: apiField },
    skip: !apiField,
    fetchPolicy: 'cache-and-network',
  });
  const values = data?.memberFieldValues ?? [];
  return (
    <>
      <Input {...props} list={values.length ? id : undefined} autoComplete="off" />
      {values.length > 0 && (
        <datalist id={id}>
          {values.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      )}
    </>
  );
};

// ── Form ────────────────────────────────────────────────────────────────────

/**
 * Creates or edits a person's record and account. `member` null creates one.
 * The photo is uploaded once the record is saved.
 */
const MemberForm: React.FC<{
  open: boolean;
  member: User | null;
  onClose: () => void;
  onSaved: (user: User) => void;
}> = ({ open, member, onClose, onSaved }) => {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const { user: viewer } = useAuth();
  const initialPasswordDays = useInstitution().institution?.initialPasswordDays ?? 30;
  const creating = !member;
  const isSelf = !!member && member.id === viewer?.id;
  const isAdmin = viewer?.role === 'ADMIN';
  // Only admins give staff roles, and nobody changes their own.
  const canSetRole = isAdmin && !isSelf;
  const legacyStudent = member?.category === 'STUDENT' && !member.matricule;

  const [draft, setDraft] = useState<MemberDraft>(() => toDraft(member));
  const [photo, setPhoto] = useState<{ dataUrl: string | null; remove: boolean }>({ dataUrl: null, remove: false });
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(toDraft(member));
    setPhoto({ dataUrl: null, remove: false });
    setPhotoError(null);
    setShowErrors(false);
    setError(null);
  }, [open, member]);

  const [createUser, { loading: creatingUser }] = useMutation<{ createUser: User }>(CREATE_USER, { errorPolicy: 'none' });
  const [updateUser, { loading: updating }] = useMutation<{ updateUser: User }>(UPDATE_USER, { errorPolicy: 'none' });
  const [uploadPhoto, { loading: uploading }] = useMutation(UPLOAD_PROFILE_PICTURE, { errorPolicy: 'none' });
  const saving = creatingUser || updating || uploading;

  // Where the institution has entered its structure, people are filed under it.
  const { data: structureData } = useQuery<{ academicStructure: AcademicStructure }>(GET_ACADEMIC_STRUCTURE, {
    skip: !open,
  });
  const structure = structureData?.academicStructure;
  const hasUnits = !!structure?.units.length;
  const hasLevels = !!structure?.levels.length;
  const unitOptions = useMemo(() => {
    const rows = treeOrder((structure?.units ?? []).map((u) => ({ ...u, key: u.id, parentKey: u.parentId })));
    return rows.map(({ unit, depth }) => ({
      id: unit.id,
      kind: unit.kind,
      // Indented under what it belongs to; native selects keep leading em spaces.
      label: `${'\u2003'.repeat(depth)}${unit.name}${unit.code ? ` (${unit.code})` : ''}`,
    }));
  }, [structure]);

  const countries = useMemo(() => countriesByName(i18n.language), [i18n.language]);
  const nearby = useMemo(() => countries.filter((c) => NEARBY_COUNTRIES.includes(c.code)), [countries]);

  const errors = draftErrors(draft, creating, legacyStudent, t);
  const shown = (key: keyof typeof errors) => (showErrors ? errors[key] : null);
  const set = <K extends keyof MemberDraft>(key: K, value: MemberDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const currentPhoto = photo.dataUrl ?? (photo.remove ? null : member?.profilePicture ?? null);

  const pickPhoto = async (file: File | undefined) => {
    if (!file) return;
    setPhotoError(null);
    try {
      const dataUrl = await readPhoto(file, t);
      setPhoto({ dataUrl, remove: false });
    } catch (e) {
      setPhotoError((e as Error).message);
    }
  };

  const save = async () => {
    if (Object.values(errors).some(Boolean)) {
      setShowErrors(true);
      throw new Error('invalid');
    }
    setError(null);
    const input = toInput(draft, { creating, canSetRole, isSelf, hasUnits, hasLevels });
    let saved: User;
    try {
      if (creating) {
        const { data } = await createUser({ variables: { input } });
        saved = data!.createUser;
      } else {
        if (photo.remove && !photo.dataUrl) input.profilePicture = null;
        const { data } = await updateUser({ variables: { id: member.id, input } });
        saved = data!.updateUser;
      }
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }

    // The record is saved; a photo that fails is reported, not a reason to stay.
    if (photo.dataUrl) {
      try {
        const { data } = await uploadPhoto({ variables: { userId: saved.id, imageData: photo.dataUrl } });
        saved = { ...saved, profilePicture: data?.uploadProfilePicture?.user?.profilePicture ?? saved.profilePicture };
      } catch (e) {
        addToast(t('members.photoFailed', { message: (e as Error).message, defaultValue: 'The photo was not saved.' }), 'error', 8000);
      }
    }
    addToast(
      creating
        ? t('members.created', { name: `${saved.firstName} ${saved.lastName}`, defaultValue: 'Member added' })
        : t('members.saved', 'Changes saved'),
      'success'
    );
    onSaved(saved);
  };

  const sectionTitle =
    draft.category === 'STUDENT'
      ? t('members.sectionStudies', 'Studies')
      : draft.category === 'VISITOR'
        ? t('members.sectionVisit', 'Visit')
        : t('members.sectionWork', 'Work');

  return (
    <Modal
      isOpen={open}
      type="form"
      size="lg"
      title={creating ? t('members.addTitle', 'Add a member') : t('members.editTitle', 'Edit record')}
      confirmText={creating ? t('members.add', 'Add member') : t('members.save', 'Save changes')}
      cancelText={t('common.cancel', 'Cancel')}
      onConfirm={save}
      onCancel={onClose}
      confirmDisabled={saving}
      showToast={false}
    >
      <div className="space-y-7">
        {error && <Alert tone="danger">{error}</Alert>}

        {/* Photo and category: who this is, at a glance. */}
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              className="group relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
              aria-label={currentPhoto ? t('members.photoReplace', 'Change photo') : t('members.photoAdd', 'Add a photo')}
            >
              <Avatar src={currentPhoto} firstName={draft.firstName} lastName={draft.lastName} size="xl" />
              <span className="absolute -bottom-0.5 -right-0.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-emerald-600 text-white shadow-sm transition-transform duration-200 group-hover:scale-110 dark:border-gray-900">
                <Icon name="upload" size={13} />
              </span>
            </button>
            <div className="space-y-1.5 sm:hidden">
              <PhotoButtons
                hasPhoto={!!currentPhoto}
                onPick={() => fileInput.current?.click()}
                onRemove={() => setPhoto({ dataUrl: null, remove: true })}
              />
            </div>
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-[0.8125rem] font-medium text-gray-700 dark:text-gray-300">{t('members.category', 'Category')}</p>
            <Segmented
              options={CATEGORIES.map((c) => ({ value: c, label: categoryLabel(t, c) }))}
              value={draft.category}
              onChange={(c) => set('category', c)}
              className="flex w-full [&>button]:flex-1"
            />
            <div className="hidden sm:block">
              <PhotoButtons
                hasPhoto={!!currentPhoto}
                onPick={() => fileInput.current?.click()}
                onRemove={() => setPhoto({ dataUrl: null, remove: true })}
              />
            </div>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept={PHOTO_TYPES.join(',')}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              pickPhoto(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
        {photoError && (
          <p role="alert" className="-mt-4 flex items-start gap-1 text-xs font-medium text-red-600 dark:text-red-400">
            <Icon name="alert" size={13} className="mt-px shrink-0" />
            <span>{photoError}</span>
          </p>
        )}

        <section className="space-y-4">
          <SectionLabel>{t('members.sectionIdentity', 'Identity')}</SectionLabel>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label={t('users.firstName', 'First name')}
              value={draft.firstName}
              onChange={(e) => set('firstName', e.target.value)}
              error={shown('firstName')}
              autoComplete="off"
              maxLength={100}
              required
            />
            <Input
              label={t('users.lastName', 'Last name')}
              value={draft.lastName}
              onChange={(e) => set('lastName', e.target.value)}
              error={shown('lastName')}
              autoComplete="off"
              maxLength={100}
              required
            />
            <Select label={t('members.gender', 'Gender')} value={draft.gender} onChange={(e) => set('gender', e.target.value as Gender | '')}>
              <option value="">{t('members.notGiven', 'Not given')}</option>
              <option value="FEMALE">{genderLabel(t, 'FEMALE')}</option>
              <option value="MALE">{genderLabel(t, 'MALE')}</option>
            </Select>
            <Select
              label={t('members.nationality', 'Nationality')}
              value={draft.nationality}
              onChange={(e) => set('nationality', e.target.value)}
            >
              <option value="">{t('members.notGiven', 'Not given')}</option>
              <optgroup label={t('members.nearby', 'In the region')}>
                {nearby.map((c) => (
                  <option key={`n-${c.code}`} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label={t('members.allCountries', 'All countries')}>
                {countries.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            </Select>
          </div>
        </section>

        <section className="space-y-4">
          <SectionLabel>{sectionTitle}</SectionLabel>
          <div className="grid gap-4 sm:grid-cols-2">
            {CATEGORY_FIELDS[draft.category].map((field) =>
              field === 'matricule' ? (
                <Input
                  key={field}
                  label={fieldLabel(t, field, draft.category)}
                  value={draft.matricule}
                  onChange={(e) => set('matricule', e.target.value.toUpperCase())}
                  placeholder={fieldPlaceholder(t, field, draft.category)}
                  error={showErrors || draft.matricule ? errors.matricule : null}
                  hint={
                    legacyStudent && !draft.matricule
                      ? t('members.matriculeMissing', 'This student has no matricule yet.')
                      : undefined
                  }
                  required={draft.category === 'STUDENT'}
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="characters"
                  maxLength={40}
                />
              ) : (field === 'level' && hasLevels) ||
                ((field === 'fieldOfStudy' || field === 'department') && hasUnits) ? (
                <div
                  key={field}
                  className={field === 'fieldOfStudy' ? 'space-y-2 sm:col-span-2' : 'space-y-2'}
                >
                  <Select
                    label={fieldLabel(t, field, draft.category)}
                    value={field === 'level' ? draft.levelId : draft.unitId}
                    onChange={(e) => set(field === 'level' ? 'levelId' : 'unitId', e.target.value)}
                  >
                    <option value="">{t('members.notGiven', 'Not given')}</option>
                    {field === 'level'
                      ? structure!.levels.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))
                      : unitOptions
                          // Teachers and staff belong to faculties and departments.
                          .filter((o) => field === 'fieldOfStudy' || o.kind !== 'PROGRAMME' || o.id === draft.unitId)
                          .map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.label}
                            </option>
                          ))}
                    <option value={OTHER}>{t('members.notInList', 'Not in the list: type it')}</option>
                  </Select>
                  {(field === 'level' ? draft.levelId : draft.unitId) === OTHER && (
                    <SuggestInput
                      field={field}
                      aria-label={fieldLabel(t, field, draft.category)}
                      value={draft[field]}
                      onChange={(e) => set(field, e.target.value)}
                      placeholder={fieldPlaceholder(t, field, draft.category)}
                      maxLength={120}
                      autoFocus
                    />
                  )}
                </div>
              ) : (
                <SuggestInput
                  key={field}
                  field={field}
                  label={fieldLabel(t, field, draft.category)}
                  value={draft[field]}
                  onChange={(e) => set(field, e.target.value)}
                  placeholder={fieldPlaceholder(t, field, draft.category)}
                  maxLength={120}
                  wrapperClassName={field === 'fieldOfStudy' || field === 'organisation' ? 'sm:col-span-2' : undefined}
                />
              )
            )}
          </div>
        </section>

        <section className="space-y-4">
          <SectionLabel>{t('members.sectionContact', 'Contact')}</SectionLabel>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              type="email"
              inputMode="email"
              autoCapitalize="none"
              spellCheck={false}
              label={t('users.email', 'Email')}
              value={draft.email}
              onChange={(e) => set('email', e.target.value)}
              error={shown('email')}
              hint={
                hasMatriculeField(draft.category)
                  ? t('members.emailOptionalHint', 'Optional when there is a matricule: they can sign in with either.')
                  : undefined
              }
              autoComplete="off"
              maxLength={200}
              required={!hasMatriculeField(draft.category)}
            />
            <Input
              type="tel"
              inputMode="tel"
              label={t('members.phone', 'Phone')}
              value={draft.phone}
              onChange={(e) => set('phone', e.target.value)}
              error={shown('phone')}
              placeholder="+237 6 99 00 00 00"
              maxLength={30}
            />
          </div>
        </section>

        <section className="space-y-4">
          <SectionLabel>{t('members.sectionAccount', 'Account')}</SectionLabel>
          <div className="grid gap-4 sm:grid-cols-2">
            {canSetRole && (
              <Select
                label={t('users.role', 'Role')}
                hint={t('members.roleHint', 'What they can do in Libroware.')}
                value={draft.role}
                onChange={(e) => set('role', e.target.value as Role)}
              >
                <option value="USER">{t('users.roleUser', 'Member')}</option>
                <option value="LIBRARIAN">{t('users.roleLibrarian', 'Librarian')}</option>
                <option value="ADMIN">{t('users.roleAdmin', 'Admin')}</option>
              </Select>
            )}
            <Input
              type="password"
              autoComplete="new-password"
              label={creating ? t('users.password', 'Password') : t('users.newPasswordOptional', 'New password (optional)')}
              value={draft.password}
              onChange={(e) => set('password', e.target.value)}
              error={showErrors || draft.password ? errors.password : null}
              hint={
                !isSelf && draft.requiresPasswordChange && (creating || draft.password)
                  ? t('members.passwordExpiryHint', {
                      count: initialPasswordDays,
                      defaultValue: `If it is never changed, it stops working after ${initialPasswordDays} days.`,
                    })
                  : undefined
              }
              required={creating}
            />
          </div>
          {!isSelf && (
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 dark:border-gray-700 dark:bg-gray-800/60">
              <Checkbox
                checked={draft.requiresPasswordChange}
                onChange={(e) => set('requiresPasswordChange', e.target.checked)}
                label={t('users.requirePasswordChange', 'Ask for a new password at first sign-in')}
                description={t(
                  'users.requirePasswordChangeHint',
                  'The member sets their own password the first time they sign in.'
                )}
              />
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
};

const PhotoButtons: React.FC<{ hasPhoto: boolean; onPick: () => void; onRemove: () => void }> = ({
  hasPhoto,
  onPick,
  onRemove,
}) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button size="sm" variant="ghost" icon="upload" onClick={onPick}>
        {hasPhoto ? t('members.photoReplace', 'Change photo') : t('members.photoAdd', 'Add a photo')}
      </Button>
      {hasPhoto && (
        <Button size="sm" variant="ghost" icon="trash" onClick={onRemove}>
          {t('wizard.logoRemove', 'Remove')}
        </Button>
      )}
    </div>
  );
};

export default MemberForm;
