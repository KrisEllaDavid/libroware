import React, { createContext, useCallback, useContext, useMemo } from 'react';
import { useMutation, useQuery } from '@apollo/client';
import { useTranslation } from 'react-i18next';
import { GET_INSTITUTION } from '../graphql/queries';
import { UPDATE_LIBRARY_RULES } from '../graphql/mutations';
import type { Institution } from '../types';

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
 * Saves the library rules. The Institution type has no id for Apollo to
 * normalise on, so the result is written back over the cached settings here.
 */
export function useUpdateLibraryRules() {
  return useMutation<{ updateLibraryRules: Institution }>(UPDATE_LIBRARY_RULES, {
    update(cache, { data }) {
      if (data) cache.writeQuery({ query: GET_INSTITUTION, data: { institution: data.updateLibraryRules } });
    },
  });
}
