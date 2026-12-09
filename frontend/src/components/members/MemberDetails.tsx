import React from 'react';
import { useTranslation } from 'react-i18next';
import { useInstitution } from '../../context/InstitutionContext';
import type { User } from '../../types';
import Modal from '../Modal';
import { Avatar, SectionLabel, Tag } from '../ui';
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

/** A person's record, read-only, with their borrowing standing. */
const MemberDetails: React.FC<{
  member: User | null;
  canEdit: boolean;
  onEdit: () => void;
  onClose: () => void;
}> = ({ member, canEdit, onEdit, onClose }) => {
  const { t, i18n } = useTranslation();
  const { finesEnabled, formatMoney } = useInstitution();
  if (!member) return null;

  const category = member.category ?? 'STUDENT';
  const roleLabel =
    member.role === 'ADMIN' ? t('users.roleAdmin', 'Admin') : member.role === 'LIBRARIAN' ? t('users.roleLibrarian', 'Librarian') : null;
  const summary = recordSummary(member);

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
              {member.requiresPasswordChange && (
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
              <a href={`mailto:${member.email}`} className="text-emerald-700 hover:underline dark:text-emerald-300">
                {member.email}
              </a>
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
