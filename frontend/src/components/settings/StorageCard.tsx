import React from 'react';
import { useMutation, useQuery } from '@apollo/client';
import { useTranslation } from 'react-i18next';
import { COPY_REMOTE_IMAGES, SET_STORAGE_DRIVER } from '../../graphql/mutations';
import { GET_STORAGE_STATUS } from '../../graphql/queries';
import type { CopyRemoteResult, StorageDriver, StorageStatus } from '../../types';
import { useToast } from '../../context/ToastContext';
import { Button, Card, CardBody, CardHeader, Icon, SectionLabel, Skeleton, cn } from '../ui';

const DRIVERS: StorageDriver[] = ['LOCAL', 'CLOUDINARY'];

/** "3.4 MB", in the reader's language. Powers of 1024, as file managers count. */
export function formatBytes(bytes: number, language: string): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: units[unit],
    unitDisplay: 'short',
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
}

/** Admin → Settings: where files are stored, and images still on the internet. */
const StorageCard: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const { data, error } = useQuery<{ storageStatus: StorageStatus }>(GET_STORAGE_STATUS, {
    fetchPolicy: 'cache-and-network',
  });
  const [setDriver, { loading: switching }] = useMutation<{ setStorageDriver: StorageStatus }>(SET_STORAGE_DRIVER, {
    errorPolicy: 'none',
    update: (cache, { data: saved }) => {
      if (saved) cache.writeQuery({ query: GET_STORAGE_STATUS, data: { storageStatus: saved.setStorageDriver } });
    },
  });
  const [copy, { loading: copying }] = useMutation<{ copyRemoteImages: CopyRemoteResult }>(COPY_REMOTE_IMAGES, {
    errorPolicy: 'none',
    refetchQueries: [GET_STORAGE_STATUS],
  });
  const status = data?.storageStatus;

  const name = (driver: StorageDriver) =>
    driver === 'LOCAL' ? t('storage.local', 'This server') : t('storage.cloudinary', 'Cloudinary');

  const choose = async (driver: StorageDriver) => {
    if (!status || driver === status.driver) return;
    try {
      await setDriver({ variables: { driver } });
      addToast(t('storage.switched', 'New files will be stored on {{name}}', { name: name(driver) }), 'success');
    } catch (e) {
      addToast((e as Error).message, 'error');
    }
  };

  const copyNow = async () => {
    try {
      const { data: result } = await copy();
      const r = result?.copyRemoteImages;
      if (!r) return;
      if (r.offline && r.copied === 0) {
        addToast(
          t('storage.offline', 'The server cannot reach the internet right now. It tries again every 30 minutes.'),
          'warning'
        );
        return;
      }
      const parts = [t('storage.copied', { count: r.copied, defaultValue: 'Copied {{count}} images.' })];
      if (r.failed) parts.push(t('storage.copyFailed', { count: r.failed, defaultValue: '{{count}} could not be read; they are tried again later.' }));
      if (r.dropped) parts.push(t('storage.copyDropped', { count: r.dropped, defaultValue: '{{count}} no longer had an image, and were cleared.' }));
      addToast(parts.join(' '), r.failed ? 'warning' : 'success');
    } catch (e) {
      addToast((e as Error).message, 'error');
    }
  };

  return (
    <Card>
      <CardHeader
        title={t('storage.title', 'Files and storage')}
        description={t('storage.description', 'Book covers, member photos and the logo.')}
      />
      <CardBody className="space-y-6">
        {!status ? (
          error ? (
            <p className="text-sm text-red-600 dark:text-red-400">{error.message}</p>
          ) : (
            <div className="space-y-3">
              <Skeleton className="h-5 w-56" />
              <Skeleton className="h-16 w-full" />
            </div>
          )
        ) : (
          <>
            <section className="space-y-3">
              <SectionLabel>{t('storage.whereTitle', 'Where new files are stored')}</SectionLabel>
              <div role="radiogroup" aria-label={t('storage.whereTitle', 'Where new files are stored')} className="grid gap-3 sm:grid-cols-2">
                {DRIVERS.map((driver) => {
                  const available = status.available.includes(driver);
                  const selected = status.driver === driver;
                  return (
                    <button
                      key={driver}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={!available || switching}
                      onClick={() => choose(driver)}
                      className={cn(
                        'flex items-start gap-3 rounded-xl border p-4 text-left transition-colors',
                        selected
                          ? 'border-emerald-600 bg-emerald-50/60 ring-1 ring-emerald-600 dark:border-emerald-500 dark:bg-emerald-900/20 dark:ring-emerald-500'
                          : 'border-gray-200 dark:border-gray-700',
                        available && !selected && 'hover:border-gray-300 dark:hover:border-gray-600',
                        !available && 'cursor-not-allowed opacity-60'
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                          selected ? 'border-emerald-600 dark:border-emerald-500' : 'border-gray-300 dark:border-gray-600'
                        )}
                      >
                        {selected && <span className="h-2 w-2 rounded-full bg-emerald-600 dark:bg-emerald-500" />}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-gray-900 dark:text-white">{name(driver)}</span>
                        <span className="mt-0.5 block text-[0.8125rem] leading-relaxed text-gray-500 dark:text-gray-400">
                          {driver === 'LOCAL'
                            ? t('storage.localHint', 'In the storage folder, which the backup script saves with the database.')
                            : available
                              ? t('storage.cloudinaryHint', 'An online service: files show only while the server can reach the internet, and are not in the backups.')
                              : t('storage.cloudinaryMissing', 'Not set up on this server. Add CLOUDINARY_URL to its settings to offer it here.')}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-[0.8125rem] text-gray-500 dark:text-gray-400">
                {t('storage.stayPut', 'Files already stored stay where they are.')}
              </p>
            </section>

            <section className="space-y-2 border-t border-gray-100 pt-6 dark:border-gray-800">
              <SectionLabel>{t('storage.usageTitle', 'Stored files')}</SectionLabel>
              {status.usage.length === 0 ? (
                <p className="text-sm text-gray-500 dark:text-gray-400">{t('storage.noFiles', 'No files stored yet.')}</p>
              ) : (
                <ul className="space-y-1 text-sm text-gray-700 dark:text-gray-300">
                  {status.usage.map((u) => (
                    <li key={u.driver} className="flex flex-wrap gap-x-2">
                      <span className="font-medium">{name(u.driver)}</span>
                      <span className="text-gray-500 dark:text-gray-400">
                        {t('storage.fileCount', { count: u.files, defaultValue: '{{count}} files' })} ·{' '}
                        {formatBytes(u.bytes, i18n.language)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="space-y-3 border-t border-gray-100 pt-6 dark:border-gray-800">
              <SectionLabel>{t('storage.remoteTitle', 'Images on the internet')}</SectionLabel>
              {status.remoteImages === 0 ? (
                <p className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
                  <Icon name="checkCircle" className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  {t('storage.allLocal', 'Every cover and photo is stored here.')}
                </p>
              ) : (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <p className="text-sm leading-relaxed text-gray-600 dark:text-gray-300">
                    {t('storage.remoteCount', {
                      count: status.remoteImages,
                      defaultValue:
                        '{{count}} covers or photos are still at an outside address, so they show only while the device can reach the internet. The server copies them here whenever it can reach them.',
                    })}
                  </p>
                  <Button icon="download" onClick={copyNow} loading={copying} className="shrink-0 self-start">
                    {t('storage.copyNow', 'Copy now')}
                  </Button>
                </div>
              )}
            </section>
          </>
        )}
      </CardBody>
    </Card>
  );
};

export default StorageCard;
