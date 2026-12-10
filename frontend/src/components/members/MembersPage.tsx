import React, { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client';
import { useTranslation } from 'react-i18next';
import { GET_USERS } from '../../graphql/queries';
import { DELETE_USER } from '../../graphql/mutations';
import { useAuth } from '../../context/AuthContext';
import { useInstitution } from '../../context/InstitutionContext';
import { useToast } from '../../context/ToastContext';
import type { MemberCategory, User } from '../../types';
import DeleteConfirmation from '../DeleteConfirmation';
import Pagination from '../common/Pagination';
import {
  Avatar,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  IconButton,
  PageHeader,
  SearchInput,
  Segmented,
  Skeleton,
  Tag,
} from '../ui';
import MemberDetails, { roleTone } from './MemberDetails';
import MemberForm from './MemberForm';
import { CATEGORIES, categoryLabel, recordSummary } from './memberFields';

const PAGE_SIZE = 25;

type Filter = MemberCategory | 'ALL';
type Status = 'ACTIVE' | 'INACTIVE' | 'ALL';
const STATUSES: Status[] = ['ACTIVE', 'INACTIVE', 'ALL'];

/**
 * Admin → Users: everyone with an account, and the record the library keeps
 * about them. Librarians keep members' records; admins keep everyone's.
 */
const MembersPage: React.FC = () => {
  const { t } = useTranslation();
  const { user: viewer } = useAuth();
  const { finesEnabled, formatMoney } = useInstitution();
  const { addToast } = useToast();
  const isAdmin = viewer?.role === 'ADMIN';

  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');
  // Switched-off accounts stay out of the way until asked for.
  const [status, setStatus] = useState<Status>('ACTIVE');
  const [page, setPage] = useState(0);
  const [viewing, setViewing] = useState<User | null>(null);
  const [editing, setEditing] = useState<{ member: User | null } | null>(null);
  const [deleting, setDeleting] = useState<User | null>(null);

  // Searching as you type, without a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => setPage(0), [term, filter, status]);

  const { data, loading, error, refetch } = useQuery<{ users: User[]; usersCount: number; inactiveCount: number }>(GET_USERS, {
    variables: {
      skip: page * PAGE_SIZE,
      take: PAGE_SIZE,
      search: term || null,
      category: filter === 'ALL' ? null : filter,
      status: status === 'ALL' ? null : status,
    },
    fetchPolicy: 'cache-and-network',
  });
  const users = data?.users ?? [];
  const total = data?.usersCount ?? 0;
  const showStatus = !!data?.inactiveCount || status !== 'ACTIVE';

  const [deleteUser, { loading: deletingUser }] = useMutation(DELETE_USER, { errorPolicy: 'none' });

  const canManage = (u: User) => isAdmin || (viewer?.role === 'LIBRARIAN' && (u.role === 'USER' || u.id === viewer.id));

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await deleteUser({ variables: { id: deleting.id } });
      addToast(t('members.deleted', { name: `${deleting.firstName} ${deleting.lastName}`, defaultValue: 'Moved to the recycle bin' }), 'success');
      setDeleting(null);
      refetch();
    } catch (e) {
      addToast((e as Error).message, 'error');
    }
  };

  const filters: { value: Filter; label: string }[] = [
    { value: 'ALL', label: t('members.all', 'All') },
    ...CATEGORIES.map((c) => ({ value: c as Filter, label: categoryLabel(t, c, true) })),
  ];

  const renderList = () => {
    if (error && !data) {
      return <ErrorState message={error.message} onRetry={() => refetch()} retryLabel={t('users.refresh', 'Refresh')} />;
    }
    if (loading && !data) {
      return (
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {Array.from({ length: 6 }).map((_, i) => (
            <li key={i} className="flex items-center gap-4 px-5 py-4 sm:px-6">
              <Skeleton className="h-10 w-10 rounded-full" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3 w-56" />
              </div>
              <Skeleton className="h-6 w-16" />
            </li>
          ))}
        </ul>
      );
    }
    if (users.length === 0) {
      const filtered = !!term || filter !== 'ALL' || showStatus;
      return (
        <EmptyState
          icon="users"
          title={filtered ? t('members.noMatchTitle', 'Nobody matches') : t('members.noMembersTitle', 'No members yet')}
          description={
            filtered
              ? t('members.noMatchHint', 'Try another name, matricule or phone number, or another category.')
              : t('members.noMembersHint', 'Add the first member, or import a list later.')
          }
          action={
            filtered ? (
              <Button
                variant="secondary"
                icon="close"
                onClick={() => {
                  setSearch('');
                  setFilter('ALL');
                  // Nobody active matches: widen to everyone rather than show the same empty list.
                  setStatus(status === 'ACTIVE' && !term && filter === 'ALL' ? 'ALL' : 'ACTIVE');
                }}
              >
                {t('members.clearFilters', 'Clear the search')}
              </Button>
            ) : (
              <Button variant="primary" icon="userPlus" onClick={() => setEditing({ member: null })}>
                {t('members.add', 'Add member')}
              </Button>
            )
          }
        />
      );
    }

    return (
      <ul className="divide-y divide-gray-100 dark:divide-gray-800">
        {users.map((u) => {
          const summary = recordSummary(u);
          const role = u.role === 'ADMIN' ? t('users.roleAdmin') : u.role === 'LIBRARIAN' ? t('users.roleLibrarian') : null;
          return (
            <li key={u.id} className="group relative flex items-center gap-3 px-4 py-3.5 transition-colors duration-150 hover:bg-gray-50 dark:hover:bg-gray-800/50 sm:gap-4 sm:px-6">
              <Avatar src={u.profilePicture} firstName={u.firstName} lastName={u.lastName} size="md" className="shrink-0" />

              <div className="min-w-0 flex-1">
                {/* The whole row opens the record; the action buttons sit above this link. */}
                <button
                  type="button"
                  onClick={() => setViewing(u)}
                  className="text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-emerald-500"
                >
                  <span className="block truncate text-sm font-semibold text-gray-900 dark:text-white">
                    {u.firstName} {u.lastName}
                  </span>
                </button>
                <p className="mt-0.5 truncate text-[0.8125rem] text-gray-500 dark:text-gray-400">
                  {summary ? <span className="font-medium text-gray-700 dark:text-gray-300">{summary}</span> : u.email}
                  {summary && u.email && <span className="hidden md:inline"> · {u.email}</span>}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Tag tone="neutral" size="sm">
                    {categoryLabel(t, u.category ?? 'STUDENT')}
                  </Tag>
                  {role && (
                    <Tag tone={roleTone(u.role)} size="sm">
                      {role}
                    </Tag>
                  )}
                  {u.inactiveAt && (
                    <Tag tone="danger" size="sm">
                      {t('members.inactive', 'Inactive')}
                    </Tag>
                  )}
                  {u.requiresPasswordChange && !u.inactiveAt && (
                    <Tag tone="warning" size="sm">
                      {t('users.newAccount')}
                    </Tag>
                  )}
                  {!!u.activeBorrowCount && (
                    <Tag tone="neutral" size="sm" icon="bookmark">
                      {t('users.activeLoans', { count: u.activeBorrowCount })}
                    </Tag>
                  )}
                  {!!u.overdueBorrowCount && (
                    <Tag tone="danger" size="sm" icon="clock">
                      {t('users.overdue', { count: u.overdueBorrowCount })}
                    </Tag>
                  )}
                  {finesEnabled && !!u.outstandingFines && (
                    <Tag tone="warning" size="sm" icon="coins">
                      {t('users.owed', { amount: formatMoney(u.outstandingFines) })}
                    </Tag>
                  )}
                </div>
              </div>

              {canManage(u) && (
                <div className="relative z-[1] flex shrink-0 items-center gap-0.5">
                  <IconButton icon="edit" label={t('members.editRecord', 'Edit record')} onClick={() => setEditing({ member: u })} />
                  {isAdmin && (
                    <IconButton
                      icon="trash"
                      tone="danger"
                      label={u.id === viewer?.id ? t('users.cannotDeleteSelf') : t('users.deleteUser')}
                      disabled={u.id === viewer?.id}
                      onClick={() => setDeleting(u)}
                    />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="users"
        eyebrow={t('admin.tabs.users', 'Users')}
        title={t('members.title', 'Members')}
        description={t('members.subtitle', 'Students, teachers, staff and visitors: their records, accounts and borrowing.')}
        actions={
          <Button variant="primary" icon="userPlus" onClick={() => setEditing({ member: null })}>
            {t('members.add', 'Add member')}
          </Button>
        }
      />

      <Card>
        <CardHeader
          title={t('members.listTitle', 'Records')}
          description={t('members.count', { count: total, defaultValue: `${total} members` })}
          actions={
            <SearchInput
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onClear={() => setSearch('')}
              placeholder={t('members.search', 'Name, matricule, phone…')}
              wrapperClassName="sm:w-72"
            />
          }
        />
        <div className="flex flex-wrap items-center justify-between gap-2 overflow-x-auto border-b border-gray-100 px-4 py-3 dark:border-gray-800 sm:px-6">
          <Segmented options={filters} value={filter} onChange={setFilter} size="sm" />
          {showStatus && (
            <Segmented
              options={STATUSES.map((s) => ({ value: s, label: t(`members.statusFilter.${s}`) }))}
              value={status}
              onChange={setStatus}
              size="sm"
            />
          )}
        </div>

        {renderList()}

        <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />
      </Card>

      <MemberDetails
        member={viewing}
        canEdit={!!viewing && canManage(viewing)}
        onClose={() => setViewing(null)}
        onEdit={() => {
          setEditing({ member: viewing });
          setViewing(null);
        }}
        onChanged={(patch) => {
          setViewing((v) => (v && v.id === patch.id ? { ...v, ...patch } : v));
          refetch();
        }}
      />

      <MemberForm
        open={!!editing}
        member={editing?.member ?? null}
        onClose={() => setEditing(null)}
        onSaved={() => refetch()}
      />

      <DeleteConfirmation
        isOpen={!!deleting}
        title={t('users.deleteUser')}
        message={t('members.deleteConfirm', {
          name: deleting ? `${deleting.firstName} ${deleting.lastName}` : '',
          defaultValue: 'Their account is closed and moves to the recycle bin, where an admin can restore it.',
        })}
        confirmText={t('users.delete', 'Delete')}
        cancelText={t('common.cancel', 'Cancel')}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
        isLoading={deletingUser}
        itemType="user"
      />
    </div>
  );
};

export default MembersPage;
