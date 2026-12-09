/**
 * What the library records about each kind of person. Mirrors the API's
 * services/memberRecord.ts: fields outside someone's category stay empty.
 */

import type { TFunction } from 'i18next';
import type { Gender, MemberCategory, MemberRecord } from '../../types';
import { unitPathLabel } from '../academic/structure';

export const CATEGORIES: MemberCategory[] = ['STUDENT', 'TEACHER', 'STAFF', 'VISITOR'];

export type CategoryField = 'matricule' | 'level' | 'fieldOfStudy' | 'department' | 'position' | 'organisation' | 'idNumber';

export const CATEGORY_FIELDS: Record<MemberCategory, CategoryField[]> = {
  STUDENT: ['matricule', 'level', 'fieldOfStudy'],
  TEACHER: ['matricule', 'department', 'position'],
  STAFF: ['matricule', 'department', 'position'],
  VISITOR: ['organisation', 'idNumber'],
};

/** Fields whose earlier values are offered while typing, by their API name. */
export const SUGGESTED: Partial<Record<CategoryField, string>> = {
  level: 'LEVEL',
  fieldOfStudy: 'FIELD_OF_STUDY',
  department: 'DEPARTMENT',
  position: 'POSITION',
  organisation: 'ORGANISATION',
};

export const categoryLabel = (t: TFunction, category: MemberCategory, plural = false) =>
  plural
    ? t(`members.categoriesPlural.${category}`, { defaultValue: category })
    : t(`members.categories.${category}`, { defaultValue: category });

/** "14 days · up to 3 books · 1 renewal", or that the group may not borrow. */
export function loanRuleSummary(t: TFunction, loanDays: number, maxLoans: number, maxRenewals: number): string {
  if (maxLoans === 0) return t('loans.closed', 'No borrowing');
  return [
    t('loans.days', { count: loanDays }),
    t('loans.books', { count: maxLoans }),
    maxRenewals === 0 ? t('loans.noRenewals', 'no renewals') : t('loans.renewals', { count: maxRenewals }),
  ].join(' · ');
}

export const genderLabel = (t: TFunction, gender: Gender) => t(`members.genders.${gender}`, { defaultValue: gender });

export function fieldLabel(t: TFunction, field: CategoryField, category: MemberCategory): string {
  switch (field) {
    case 'matricule':
      return category === 'STUDENT' ? t('members.matricule', 'Matricule') : t('members.staffNumber', 'Staff matricule');
    case 'level':
      return t('members.level', 'Class');
    case 'fieldOfStudy':
      return t('members.fieldOfStudy', 'Field of study');
    case 'department':
      return t('members.department', 'Department');
    case 'position':
      return category === 'TEACHER' ? t('members.teacherTitle', 'Title or grade') : t('members.position', 'Position');
    case 'organisation':
      return t('members.organisation', 'Organisation');
    case 'idNumber':
      return t('members.idNumber', 'ID document number');
  }
}

export function fieldPlaceholder(t: TFunction, field: CategoryField, category: MemberCategory): string | undefined {
  switch (field) {
    case 'matricule':
      return category === 'STUDENT' ? '21A1234' : undefined;
    case 'level':
      return t('members.levelPlaceholder', 'L2, Master 1, Terminale C…');
    case 'fieldOfStudy':
      return t('members.fieldOfStudyPlaceholder', 'Computer science, Law…');
    case 'position':
      return category === 'TEACHER'
        ? t('members.teacherTitlePlaceholder', 'Lecturer, Professor…')
        : t('members.positionPlaceholder', 'Accountant, Secretary…');
    case 'organisation':
      return t('members.organisationPlaceholder', 'School, company…');
    case 'idNumber':
      return t('members.idNumberPlaceholder', 'National ID card, passport…');
    default:
      return undefined;
  }
}

/**
 * A record field as shown: the linked unit or level of the academic structure
 * where there is one, the free text otherwise. `full` gives a unit with what it
 * belongs to ("Faculté des Sciences › Informatique").
 */
export function recordValue(record: Partial<MemberRecord>, field: CategoryField, full = false): string | null {
  if ((field === 'fieldOfStudy' || field === 'department') && record.unit) {
    return full ? unitPathLabel(record.unit) : record.unit.name;
  }
  if (field === 'level' && record.academicLevel) return record.academicLevel.name;
  return record[field] ?? null;
}

/** One line that says who someone is: "21A1234 · L2 · Computer science". */
export function recordSummary(record: Partial<MemberRecord>): string {
  const category = record.category ?? 'STUDENT';
  return CATEGORY_FIELDS[category]
    .filter((field) => field !== 'idNumber')
    .map((field) => recordValue(record, field))
    .filter(Boolean)
    .join(' · ');
}

// ── Countries ───────────────────────────────────────────────────────────────

/** Offered first: Cameroon, then its CEMAC neighbours and the region's usual others. */
export const NEARBY_COUNTRIES = ['CM', 'CG', 'GA', 'TD', 'CF', 'GQ', 'NG', 'CD', 'FR'];

// ISO 3166-1 alpha-2, every country and territory with a code.
const ALL_COUNTRIES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO ' +
  'JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR ' +
  'MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO ' +
  'RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV ' +
  'TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' ');

const namesCache = new Map<string, Intl.DisplayNames | null>();

export function countryName(code: string | null | undefined, language: string): string {
  if (!code) return '';
  if (!namesCache.has(language)) {
    try {
      namesCache.set(language, new Intl.DisplayNames([language], { type: 'region' }));
    } catch {
      namesCache.set(language, null);
    }
  }
  return namesCache.get(language)?.of(code) ?? code;
}

/** Every country, by name in the given language. */
export function countriesByName(language: string): { code: string; name: string }[] {
  const collator = new Intl.Collator(language);
  return ALL_COUNTRIES.map((code) => ({ code, name: countryName(code, language) })).sort((a, b) =>
    collator.compare(a.name, b.name)
  );
}
