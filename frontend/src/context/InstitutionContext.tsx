import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo } from 'react';
import { type ApolloCache, useMutation, useQuery } from '@apollo/client';
import { useTranslation } from 'react-i18next';
import { GET_INSTITUTION } from '../graphql/queries';
import { REMOVE_LOGO, UPDATE_INSTITUTION_PROFILE, UPDATE_LIBRARY_RULES, UPLOAD_LOGO } from '../graphql/mutations';
import type { Institution } from '../types';
import { applyBrand } from '../theme/brand';

interface InstitutionContextValue {
  /** Null only on a first visit, before the settings have loaded once. */
  institution: Institution | null;
  /**
   * Whether this institution charges late fines. When false, nothing about
   * fines is shown anywhere: no tabs, totals, badges or wording.
   */
  finesEnabled: boolean;
  /** An amount in the institution's currency, in the current language. */
  formatMoney: (amount: number) => string;
}

const InstitutionContext = createContext<InstitutionContextValue>({
  institution: null,
  finesEnabled: false,
  formatMoney: (amount) => amount.toLocaleString(),
});

export const InstitutionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { i18n } = useTranslation();
  // The Apollo cache is persisted, so after the first visit this renders
  // straight from the last known settings, offline included.
  const { data } = useQuery<{ institution: Institution }>(GET_INSTITUTION, {
    fetchPolicy: 'cache-and-network',
  });
  const institution = data?.institution ?? null;
  const currency = institution?.currency ?? 'XAF';

  // The institution's colours, before paint so the defaults never flash.
  // Libroware's own name and icons stay as they are.
  const primaryColor = institution?.primaryColor;
  const accentColor = institution?.accentColor;
  useLayoutEffect(() => applyBrand(primaryColor, accentColor), [primaryColor, accentColor]);

  // Until someone picks a language themselves, the institution's applies.
  const defaultLanguage = institution?.defaultLanguage;
  useEffect(() => {
    if (defaultLanguage && !localStorage.getItem('libroware_lang') && i18n.language !== defaultLanguage) {
      i18n.changeLanguage(defaultLanguage);
    }
  }, [defaultLanguage, i18n]);

  const formatter = useMemo(() => {
    try {
      return new Intl.NumberFormat(i18n.language, { style: 'currency', currency });
    } catch {
      return null;
    }
  }, [i18n.language, currency]);

  const formatMoney = useCallback(
    (amount: number) => (formatter ? formatter.format(amount) : `${amount.toLocaleString()} ${currency}`),
    [formatter, currency],
  );

  const value = useMemo(
    () => ({ institution, finesEnabled: institution?.finesEnabled ?? false, formatMoney }),
    [institution, formatMoney],
  );

  return <InstitutionContext.Provider value={value}>{children}</InstitutionContext.Provider>;
};

export const useInstitution = () => useContext(InstitutionContext);

/**
 * The Institution type has no id for Apollo to normalise on, so whatever a
 * mutation returns is written back over the cached settings by hand.
 */
export function rememberInstitution(cache: ApolloCache<unknown>, institution: Institution | undefined) {
  if (institution) cache.writeQuery({ query: GET_INSTITUTION, data: { institution } });
}

// These reject when the API refuses (errorPolicy "none"), unlike the app-wide
// default of "all", so callers can await them in a try/catch.

export function useUpdateLibraryRules() {
  return useMutation<{ updateLibraryRules: Institution }>(UPDATE_LIBRARY_RULES, {
    errorPolicy: 'none',
    update: (cache, { data }) => rememberInstitution(cache, data?.updateLibraryRules),
  });
}

export function useUploadLogo() {
  return useMutation<{ uploadLogo: Institution }>(UPLOAD_LOGO, {
    errorPolicy: 'none',
    update: (cache, { data }) => rememberInstitution(cache, data?.uploadLogo),
  });
}

export function useRemoveLogo() {
  return useMutation<{ removeLogo: Institution }>(REMOVE_LOGO, {
    errorPolicy: 'none',
    update: (cache, { data }) => rememberInstitution(cache, data?.removeLogo),
  });
}

export function useUpdateInstitutionProfile() {
  return useMutation<{ updateInstitutionProfile: Institution }>(UPDATE_INSTITUTION_PROFILE, {
    errorPolicy: 'none',
    update: (cache, { data }) => rememberInstitution(cache, data?.updateInstitutionProfile),
  });
}
