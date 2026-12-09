/**
 * The academic structure as an editable draft, shared by the setup wizard and
 * Admin → Settings, and the helpers that read it (tree order, labels, counts).
 *
 * A faculty holds departments and programmes; a department holds programmes;
 * any of them may stand at the top. The whole draft is saved in one go.
 */

import type { TFunction } from 'i18next';
import type { AcademicStructure, AcademicUnit, UnitKind } from '../../types';

export interface UnitDraft {
  /** Names the unit within the draft; the id for saved units. */
  key: string;
  id: string | null;
  kind: UnitKind;
  name: string;
  code: string;
  parentKey: string | null;
  memberCount: number;
}

export interface LevelDraft {
  key: string;
  id: string | null;
  name: string;
  memberCount: number;
}

export interface StructureDraft {
  units: UnitDraft[];
  levels: LevelDraft[];
}

export const EMPTY_STRUCTURE: StructureDraft = { units: [], levels: [] };

/** What each kind may hold, in the order the add buttons offer them. */
export const HOLDS: Record<UnitKind, UnitKind[]> = {
  FACULTY: ['DEPARTMENT', 'PROGRAMME'],
  DEPARTMENT: ['PROGRAMME'],
  PROGRAMME: [],
};

export const LIMITS = { name: 120, code: 20, levelName: 60 };

let counter = 0;
export const newKey = () => `new-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export const toStructureDraft = (s: AcademicStructure | null | undefined): StructureDraft => ({
  units: (s?.units ?? []).map((u) => ({
    key: u.id,
    id: u.id,
    kind: u.kind,
    name: u.name,
    code: u.code ?? '',
    parentKey: u.parentId,
    memberCount: u.memberCount,
  })),
  levels: (s?.levels ?? []).map((l) => ({ key: l.id, id: l.id, name: l.name, memberCount: l.memberCount })),
});

/** What the API takes. */
export const structureInput = (d: StructureDraft) => ({
  units: d.units.map((u) => ({
    key: u.key,
    id: u.id,
    kind: u.kind,
    name: u.name.trim(),
    code: u.code.trim() || null,
    parentKey: u.parentKey,
  })),
  levels: d.levels.map((l) => ({ id: l.id, name: l.name.trim() })),
});

/** Whether two drafts would save the same structure. */
export const sameStructure = (a: StructureDraft, b: StructureDraft) =>
  JSON.stringify(structureInput(a)) === JSON.stringify(structureInput(b));

/** Units in tree order (each followed by what it holds), with their depth. */
export function treeOrder<T extends { key: string; parentKey: string | null }>(units: T[]): Array<{ unit: T; depth: number }> {
  const keys = new Set(units.map((u) => u.key));
  const children = new Map<string | null, T[]>();
  for (const unit of units) {
    // A parent missing from the list puts the unit at the top rather than losing it.
    const parent = unit.parentKey && keys.has(unit.parentKey) ? unit.parentKey : null;
    children.set(parent, [...(children.get(parent) ?? []), unit]);
  }
  const out: Array<{ unit: T; depth: number }> = [];
  const walk = (parent: string | null, depth: number) => {
    for (const unit of children.get(parent) ?? []) {
      out.push({ unit, depth });
      walk(unit.key, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** The keys of a unit and everything under it. */
export function subtree(units: UnitDraft[], key: string): Set<string> {
  const keys = new Set([key]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const u of units) {
      if (u.parentKey && keys.has(u.parentKey) && !keys.has(u.key)) {
        keys.add(u.key);
        grew = true;
      }
    }
  }
  return keys;
}

const same = (a: string, b: string) => a.trim().localeCompare(b.trim(), undefined, { sensitivity: 'accent' }) === 0;

/**
 * Problems in the draft: per unit and per level (by key), the same checks the
 * API makes, so the save button can wait until they are fixed.
 */
export function structureErrors(d: StructureDraft, t: TFunction) {
  const units: Record<string, string> = {};
  const levels: Record<string, string> = {};
  const codes = new Map<string, string>();
  for (const u of d.units) {
    const name = u.name.trim();
    if (!name) units[u.key] = t('structure.nameRequired', 'Enter a name.');
    else if (d.units.some((o) => o !== u && o.parentKey === u.parentKey && same(o.name, name))) {
      units[u.key] = t('structure.nameTwice', 'This name is used twice here.');
    }
    const code = u.code.trim().toLowerCase();
    if (code) {
      if (codes.has(code)) units[u.key] ??= t('structure.codeTwice', { name: codes.get(code), defaultValue: 'Same code as {{name}}.' });
      else codes.set(code, name);
    }
  }
  for (const l of d.levels) {
    if (!l.name.trim()) levels[l.key] = t('structure.nameRequired', 'Enter a name.');
    else if (d.levels.some((o) => o !== l && same(o.name, l.name))) {
      levels[l.key] = t('structure.levelTwice', 'This level is listed twice.');
    }
  }
  return { units, levels, any: Object.keys(units).length + Object.keys(levels).length > 0 };
}

export const kindLabel = (t: TFunction, kind: UnitKind, plural = false) => {
  switch (kind) {
    case 'FACULTY':
      return plural ? t('structure.faculties', 'Faculties and schools') : t('structure.faculty', 'Faculty or school');
    case 'DEPARTMENT':
      return plural ? t('structure.departments', 'Departments') : t('structure.department', 'Department');
    default:
      return plural ? t('structure.programmes', 'Programmes') : t('structure.programme', 'Programme');
  }
};

/** "2 faculties · 5 departments · 12 programmes · 6 levels", or null when empty. */
export function structureSummary(t: TFunction, d: { units: Array<{ kind: UnitKind }>; levels: unknown[] }): string | null {
  const count = (kind: UnitKind) => d.units.filter((u) => u.kind === kind).length;
  const parts = [
    count('FACULTY') && t('structure.countFaculties', { count: count('FACULTY') }),
    count('DEPARTMENT') && t('structure.countDepartments', { count: count('DEPARTMENT') }),
    count('PROGRAMME') && t('structure.countProgrammes', { count: count('PROGRAMME') }),
    d.levels.length && t('structure.countLevels', { count: d.levels.length }),
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/** "Faculté des Sciences › Informatique". */
export const unitPathLabel = (unit: Pick<AcademicUnit, 'name' | 'path'>) =>
  (unit.path?.length ? unit.path : [unit.name]).join(' › ');

/** Ready-made level lists, offered while the list is empty. */
export const LEVEL_PRESETS: Array<{ id: string; levels: string[] }> = [
  { id: 'lmd', levels: ['L1', 'L2', 'L3', 'M1', 'M2', 'Doctorat'] },
  { id: 'secondary', levels: ['6e', '5e', '4e', '3e', '2nde', '1ère', 'Terminale'] },
];
