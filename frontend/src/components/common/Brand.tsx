import React from 'react';
import { assetUrl } from '../../config/api';
import { useInstitution } from '../../context/InstitutionContext';
import { cn } from '../ui';

/**
 * Whose library this is: the institution's logo and name, shown beside
 * Libroware's own mark (which never changes). Nothing until setup is done.
 *
 * `onBrand` sits on the brand-coloured nav, `onLight` on a page. Logos go on
 * a white tile, since most are drawn for a light background.
 */
export const InstitutionBadge: React.FC<{
  tone?: 'onBrand' | 'onLight';
  /** Show the name, not only the logo. */
  showName?: boolean;
  /** The full name instead of the short one. */
  fullName?: boolean;
  className?: string;
  logoClassName?: string;
  nameClassName?: string;
}> = ({ tone = 'onLight', showName = true, fullName = false, className, logoClassName, nameClassName }) => {
  const { institution } = useInstitution();
  if (!institution?.configured) return null;

  const name = fullName ? institution.name : institution.shortName || institution.name;
  const logo = institution.logoUrl;
  if (!logo && !showName) return null;

  return (
    <span className={cn('flex min-w-0 items-center gap-2', className)} title={institution.name}>
      {logo && (
        <span
          className={cn(
            'flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-white p-0.5',
            tone === 'onLight' && 'border border-gray-200 dark:border-gray-700',
            logoClassName
          )}
        >
          <img src={assetUrl(logo)} alt={showName ? '' : institution.name} className="h-full w-full object-contain" />
        </span>
      )}
      {showName && (
        <span
          className={cn(
            'truncate',
            tone === 'onBrand' ? 'text-white/90' : 'text-gray-700 dark:text-gray-200',
            nameClassName
          )}
        >
          {name}
        </span>
      )}
    </span>
  );
};
