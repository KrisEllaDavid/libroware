import React from 'react';
import { useMutation } from '@apollo/client';
import { useTranslation } from 'react-i18next';
import { SET_USER_INACTIVE } from '../../graphql/mutations';
import { useAuth } from '../../context/AuthContext';
import { useInstitution } from '../../context/InstitutionContext';
import { useToast } from '../../context/ToastContext';
import type { User } from '../../types';
import Modal from '../Modal';
import { Avatar, Button, SectionLabel, Tag } from '../ui';
import {
  CATEGORY_FIELDS,
  categoryLabel,
  countryName,
  fieldLabel,
  genderLabel,
  recordSummary,
  recordValue,
} from './memberFields';

export const roleTone = (role: string) => (role === 'ADMIN' ? 'accent' : role === 'LIBRARIAN' ? 'info' : 'neutral');

/** A person's record, read-only, with their borrowing standing and account state. */
const MemberDetails: React.FC<{
  member: User | null;
  canEdit: boolean;
  onEdit: () => void;
  onClose: () => void;
  /** After the account is switched off or back on. */
  onChanged?: (patch: Pick<User, 'id' | 'inactiveAt'>) => void;
}> = ({ member, canEdit, onEdit, onClose, onChanged }) => {
  const { t, i18n } = useTranslation();
  const { finesEnabled, formatMoney } = useInstitution();
  const { user: viewer } = useAuth();
  const { addToast } = useToast();
  const [setInactive, { loading: switching }] = useMutation<{ setUserInactive: Pick<User, 'id' | 'inactiveAt'> }>(
    SET_USER_INACTIVE,
    { errorPolicy: 'none' }
  );
  if (!member) return null;

  const category = member.category ?? 'STUDENT';
  const roleLabel =
    member.role === 'ADMIN' ? t('users.roleAdmin', 'Admin') : member.role === 'LIBRARIAN' ? t('users.roleLibrarian', 'Librarian') : null;
  const summary = recordSummary(member);
  const name = `${member.firstName} ${member.lastName}`;
  const inactive = !!member.inactiveAt;
  const longDate = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { dateStyle: 'long' });
  const expiry = member.requiresPasswordChange && member.passwordExpiresAt ? member.passwordExpiresAt : null;
  const expired = !!expiry && new Date(expiry).getTime() < Date.now();
  // Nobody switches off their own account: they would lock themselves out.
  const canSwitch = canEdit && member.id !== viewer?.id;

  const toggleActive = async () => {
    try {
      const { data } = await setInactive({ variables: { id: member.id, inactive: !inactive } });
      if (data) onChanged?.(data.setUserInactive);
      addToast(
        inactive
          ? t('members.reactivated', { name, defaultValue: 'Account active again' })
          : t('members.deactivated', { name, defaultValue: 'Account deactivated' }),
        'success'
      );
    } catch (e) {
      addToast((e as Error).message, 'error');
    }
  };

  return (
    <Modal
      isOpen
      type="form"
      size="lg"
      title={t('members.recordTitle', 'Member record')}
      confirmText={canEdit ? t('members.editRecord', 'Edit record') : t('common.close', 'Close')}
      cancelText={t('common.close', 'Close')}
      onConfirm={canEdit ? onEdit : undefined}
      onCancel={onClose}
      hideCancel={!canEdit}
      showToast={false}
      keepOpenOnConfirm={canEdit}
    >
      <div className="space-y-7">
        <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:items-center sm:text-left">
          <Avatar
            src={member.profilePicture}
            firstName={member.firstName}
            lastName={member.lastName}
            size="2xl"
          />
          <div className="min-w-0 space-y-2">
            <h3 className="font-display text-xl font-semibold tracking-tight text-gray-900 dark:text-white">
              {member.firstName} {member.lastName}
            </h3>
            {summary && <p className="text-sm text-gray-600 dark:text-gray-300">{summary}</p>}
            <div className="flex flex-wrap justify-center gap-1.5 sm:justify-start">
              <Tag tone="brand" size="sm">
                {categoryLabel(t, category)}
              </Tag>
              {roleLabel && (
                <Tag tone={roleTone(member.role)} size="sm">
                  {roleLabel}
                </Tag>
              )}
              {inactive && (
                <Tag tone="danger" size="sm">
                  {t('members.inactive', 'Inactive')}
                </Tag>
              )}
              {member.requiresPasswordChange && !inactive && (
                <Tag tone="warning" size="sm">
                  {t('users.newAccount', 'New account')}
                </Tag>
              )}
            </div>
          </div>
        </div>

        <section className="space-y-3">
          <SectionLabel>
            {category === 'STUDENT'
              ? t('members.sectionStudies', 'Studies')
              : category === 'VISITOR'
                ? t('members.sectionVisit', 'Visit')
                : t('members.sectionWork', 'Work')}
          </SectionLabel>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {CATEGORY_FIELDS[category].map((field) => (
              <Item key={field} label={fieldLabel(t, field, category)} mono={field === 'matricule'}>
                {recordValue(member, field, true)}
              </Item>
            ))}
          </dl>
        </section>

        <section className="space-y-3">
          <SectionLabel>{t('members.sectionIdentity', 'Identity')}</SectionLabel>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            <Item label={t('members.gender', 'Gender')}>{member.gender ? genderLabel(t, member.gender) : null}</Item>
            <Item label={t('members.nationality', 'Nationality')}>{countryName(member.nationality, i18n.language) || null}</Item>
          </dl>
        </section>

        <section className="space-y-3">
          <SectionLabel>{t('members.sectionContact', 'Contact')}</SectionLabel>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            <Item label={t('users.email', 'Email')}>
              {member.email ? (
                <a href={`mailto:${member.email}`} className="text-emerald-700 hover:underline dark:text-emerald-300">
                  {member.email}
                </a>
              ) : null}
            </Item>
            <Item label={t('members.phone', 'Phone')}>
              {member.phone ? (
                <a href={`tel:${member.phone.replace(/[^\d+]/g, '')}`} className="text-emerald-700 hover:underline dark:text-emerald-300">
                  {member.phone}
                </a>
              ) : null}
            </Item>
          </dl>
        </section>

        <section className="space-y-3">
          <SectionLabel>{t('members.sectionBorrowing', 'Borrowing')}</SectionLabel>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label={t('members.activeLoans', 'On loan')} value={member.activeBorrowCount ?? 0} />
            <Stat label={t('members.overdueLoans', 'Overdue')} value={member.overdueBorrowCount ?? 0} danger />
            {finesEnabled && <Stat label={t('members.owed', 'Owed')} value={formatMoney(member.outstandingFines ?? 0)} danger={!!member.outstandingFines} />}
          </dl>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {t('members.since', {
              date: new Date(member.createdAt).toLocaleDateString(i18n.language, { dateStyle: 'long' }),
              defaultValue: 'Member since {{date}}',
            })}
          </p>
        </section>

        <section className="space-y-3">
          <SectionLabel>{t('members.sectionAccount', 'Account')}</SectionLabel>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            <Item label={t('members.status', 'Status')}>
              {inactive ? (
                <span className="font-medium text-red-700 dark:text-red-300">
                  {t('members.inactiveSince', { date: longDate(member.inactiveAt!), defaultValue: 'Inactive since {{date}}' })}
                </span>
              ) : (
                t('members.activeAccount', 'Active: can sign in and borrow')
              )}
            </Item>
            {expiry && (
              <Item label={t('users.password', 'Password')}>
                <span className={expired ? 'font-medium text-amber-700 dark:text-amber-300' : undefined}>
                  {expired
                    ? t('members.passwordExpired', { date: longDate(expiry), defaultValue: 'First password expired on {{date}}' })
                    : t('members.passwordExpires', { date: longDate(expiry), defaultValue: 'First password works until {{date}}' })}
                </span>
              </Item>
            )}
          </dl>
          {canSwitch && (
            <div className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3.5 dark:border-gray-700 dark:bg-gray-800/60 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs leading-relaxed text-gray-600 dark:text-gray-400">
                {inactive
                  ? t('members.inactiveHint', 'Cannot sign in or borrow. Their record and history are kept.')
                  : t('members.deactivateHint', 'They are signed out and cannot sign in or borrow until the account is reactivated.')}
              </p>
              <Button
                size="sm"
                variant={inactive ? 'primary' : 'secondary'}
                icon={inactive ? 'restore' : 'lock'}
                loading={switching}
                onClick={toggleActive}
                className="shrink-0 self-start sm:self-auto"
              >
                {inactive ? t('members.reactivate', 'Reactivate account') : t('members.deactivate', 'Deactivate account')}
              </Button>
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
};

const Item: React.FC<{ label: string; mono?: boolean; children: React.ReactNode }> = ({ label, mono, children }) => {
  const { t } = useTranslation();
  const empty = children === null || children === undefined || children === '';
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-gray-500 dark:text-gray-400">{label}</dt>
      <dd
        className={
          empty
            ? 'mt-0.5 text-sm text-gray-400 dark:text-gray-500'
            : `mt-0.5 break-words text-sm text-gray-900 dark:text-white ${mono ? 'font-mono tracking-tight' : ''}`
        }
      >
        {empty ? t('members.notRecorded', 'Not recorded') : children}
      </dd>
    </div>
  );
};

const Stat: React.FC<{ label: string; value: React.ReactNode; danger?: boolean }> = ({ label, value, danger }) => (
  <div className="rounded-xl border border-gray-200 px-3.5 py-3 dark:border-gray-800">
    <dt className="text-xs font-medium text-gray-500 dark:text-gray-400">{label}</dt>
    <dd
      className={`mt-1 font-display text-lg font-semibold tabular-nums ${
        danger && value !== 0 ? 'text-red-600 dark:text-red-400' : 'text-gray-900 dark:text-white'
      }`}
    >
      {value}
    </dd>
  </div>
);

export default MemberDetails;
