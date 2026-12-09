import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UnitKind } from '../../types';
import Modal from '../Modal';
import { Button, Icon, IconButton, Input, SectionLabel, Tag, cn } from '../ui';
import {
  HOLDS,
  LEVEL_PRESETS,
  LIMITS,
  type LevelDraft,
  type StructureDraft,
  type UnitDraft,
  kindLabel,
  newKey,
  structureErrors,
  subtree,
  treeOrder,
} from './structure';

/**
 * Edits the academic structure as a draft: faculties, departments and
 * programmes as an indented tree, then the levels in order. Nothing is saved
 * here; the setup wizard and Settings save the draft in one go.
 */
const StructureEditor: React.FC<{ draft: StructureDraft; onChange: (draft: StructureDraft) => void }> = ({
  draft,
  onChange,
}) => {
  const { t } = useTranslation();
  const errors = structureErrors(draft, t);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [removal, setRemoval] = useState<{ title: string; members: number; apply: () => void } | null>(null);

  // ── Units ──
  const rows = treeOrder(draft.units);
  const setUnit = (key: string, change: Partial<UnitDraft>) =>
    onChange({ ...draft, units: draft.units.map((u) => (u.key === key ? { ...u, ...change } : u)) });
  const addUnit = (parentKey: string | null, kind: UnitKind) => {
    const key = newKey();
    onChange({ ...draft, units: [...draft.units, { key, id: null, kind, name: '', code: '', parentKey, memberCount: 0 }] });
    setFocusKey(key);
  };
  const removeUnit = (unit: UnitDraft) => {
    const keys = subtree(draft.units, unit.key);
    const apply = () => onChange({ ...draft, units: draft.units.filter((u) => !keys.has(u.key)) });
    const members = draft.units.filter((u) => keys.has(u.key)).reduce((sum, u) => sum + u.memberCount, 0);
    // Saved units that hold others or have members are worth a second look.
    if (members > 0 || (unit.id && keys.size > 1)) {
      setRemoval({ title: unit.name.trim() || kindLabel(t, unit.kind), members, apply });
    } else apply();
  };

  // ── Levels ──
  const setLevel = (key: string, name: string) =>
    onChange({ ...draft, levels: draft.levels.map((l) => (l.key === key ? { ...l, name } : l)) });
  const addLevel = () => {
    const key = newKey();
    onChange({ ...draft, levels: [...draft.levels, { key, id: null, name: '', memberCount: 0 }] });
    setFocusKey(key);
  };
  const moveLevel = (index: number, by: -1 | 1) => {
    const levels = [...draft.levels];
    const [level] = levels.splice(index, 1);
    levels.splice(index + by, 0, level!);
    onChange({ ...draft, levels });
  };
  const removeLevel = (level: LevelDraft) => {
    const apply = () => onChange({ ...draft, levels: draft.levels.filter((l) => l.key !== level.key) });
    if (level.memberCount > 0) setRemoval({ title: level.name.trim(), members: level.memberCount, apply });
    else apply();
  };
  const usePreset = (levels: string[]) =>
    onChange({ ...draft, levels: levels.map((name) => ({ key: newKey(), id: null, name, memberCount: 0 })) });

  const placeholder: Record<UnitKind, string> = {
    FACULTY: t('structure.facultyPlaceholder', 'Faculté des Sciences'),
    DEPARTMENT: t('structure.departmentPlaceholder', 'Mathématiques et Informatique'),
    PROGRAMME: t('structure.programmePlaceholder', 'Licence en Informatique'),
  };

  return (
    // Enter in a name box must not submit the wizard's form around the editor.
    <div
      className="space-y-8"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault();
      }}
    >
      <section className="space-y-3">
        <SectionLabel>{t('structure.unitsTitle', 'Faculties, departments and programmes')}</SectionLabel>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t(
            'structure.unitsHint',
            'A faculty or school holds departments and programmes; a department holds programmes. Without faculties, start straight from departments or programmes.'
          )}
        </p>

        {rows.length > 0 && (
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
            {rows.map(({ unit, depth }) => {
              const error = errors.units[unit.key];
              const label = kindLabel(t, unit.kind);
              return (
                <li
                  key={unit.key}
                  style={{ ['--depth' as string]: depth }}
                  className="flex flex-wrap items-center gap-x-2 gap-y-2 py-2.5 pl-[calc(0.75rem+var(--depth)*1rem)] pr-2 sm:pl-[calc(0.75rem+var(--depth)*1.75rem)]"
                >
                  {/* A phone shows kind and delete, then name and code, then the add
                      buttons; wider screens keep the row on one line. */}
                  {depth > 0 && <Icon name="chevronRight" size={14} className="shrink-0 text-gray-300 dark:text-gray-600" />}
                  <Tag size="sm" tone={unit.kind === 'FACULTY' ? 'brand' : 'neutral'} className="shrink-0">
                    {label}
                  </Tag>
                  <div className="order-2 flex basis-full gap-2 sm:order-none sm:min-w-[14rem] sm:flex-1 sm:basis-auto">
                    <div className="min-w-0 flex-1">
                      <Input
                        aria-label={`${label}: ${t('structure.name', 'name')}`}
                        value={unit.name}
                        onChange={(e) => setUnit(unit.key, { name: e.target.value })}
                        placeholder={placeholder[unit.kind]}
                        maxLength={LIMITS.name}
                        invalid={!!error}
                        autoFocus={unit.key === focusKey}
                      />
                    </div>
                    <div className="w-20 shrink-0 sm:w-24">
                      <Input
                        aria-label={`${label}: ${t('structure.code', 'code')}`}
                        value={unit.code}
                        onChange={(e) => setUnit(unit.key, { code: e.target.value.toUpperCase() })}
                        placeholder={t('structure.codePlaceholder', 'Code')}
                        maxLength={LIMITS.code}
                        autoCapitalize="characters"
                        spellCheck={false}
                      />
                    </div>
                  </div>
                  {HOLDS[unit.kind].length > 0 && (
                    <div className="order-3 flex items-center gap-1 sm:order-none">
                      {HOLDS[unit.kind].map((kind) => (
                        <Button key={kind} size="sm" variant="ghost" icon="plus" onClick={() => addUnit(unit.key, kind)}>
                          {kindLabel(t, kind)}
                        </Button>
                      ))}
                    </div>
                  )}
                  <IconButton
                    icon="trash"
                    tone="danger"
                    size="sm"
                    className="order-1 ml-auto sm:order-none sm:ml-0"
                    label={t('structure.remove', { name: unit.name || label, defaultValue: 'Remove {{name}}' })}
                    onClick={() => removeUnit(unit)}
                  />
                  {(error || unit.memberCount > 0) && (
                    <p
                      className={cn(
                        'order-4 basis-full text-xs sm:order-none',
                        error ? 'font-medium text-red-600 dark:text-red-400' : 'text-gray-400 dark:text-gray-500'
                      )}
                    >
                      {error ?? t('structure.memberCount', { count: unit.memberCount })}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon="plus" onClick={() => addUnit(null, 'FACULTY')}>
            {kindLabel(t, 'FACULTY')}
          </Button>
          <Button size="sm" variant="ghost" icon="plus" onClick={() => addUnit(null, 'DEPARTMENT')}>
            {kindLabel(t, 'DEPARTMENT')}
          </Button>
          <Button size="sm" variant="ghost" icon="plus" onClick={() => addUnit(null, 'PROGRAMME')}>
            {kindLabel(t, 'PROGRAMME')}
          </Button>
        </div>
      </section>

      <section className="space-y-3 border-t border-gray-100 pt-6 dark:border-gray-800">
        <SectionLabel>{t('structure.levelsTitle', 'Levels or classes')}</SectionLabel>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('structure.levelsHint', 'In order, lowest first. Each student is filed under one.')}
        </p>

        {draft.levels.length === 0 ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-gray-200 p-3 dark:border-gray-700">
            <span className="text-sm text-gray-500 dark:text-gray-400">{t('structure.startFrom', 'Start from:')}</span>
            {LEVEL_PRESETS.map((preset) => (
              <Button key={preset.id} size="sm" onClick={() => usePreset(preset.levels)}>
                {preset.levels[0]} … {preset.levels[preset.levels.length - 1]}
              </Button>
            ))}
          </div>
        ) : (
          <ol className="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
            {draft.levels.map((level, index) => {
              const error = errors.levels[level.key];
              return (
                <li key={level.key} className="flex flex-wrap items-center gap-2 py-2 pl-3 pr-2">
                  <span data-numeric className="w-5 shrink-0 text-right text-xs text-gray-400 dark:text-gray-500">
                    {index + 1}
                  </span>
                  <div className="min-w-[8rem] flex-1">
                    <Input
                      aria-label={t('structure.levelName', { n: index + 1, defaultValue: 'Level {{n}}' })}
                      value={level.name}
                      onChange={(e) => setLevel(level.key, e.target.value)}
                      placeholder={t('structure.levelPlaceholder', 'L1')}
                      maxLength={LIMITS.levelName}
                      invalid={!!error}
                      autoFocus={level.key === focusKey}
                    />
                  </div>
                  <div className="flex items-center">
                    <IconButton
                      icon="chevronDown"
                      size="sm"
                      className="rotate-180"
                      label={t('structure.moveUp', 'Move up')}
                      disabled={index === 0}
                      onClick={() => moveLevel(index, -1)}
                    />
                    <IconButton
                      icon="chevronDown"
                      size="sm"
                      label={t('structure.moveDown', 'Move down')}
                      disabled={index === draft.levels.length - 1}
                      onClick={() => moveLevel(index, 1)}
                    />
                    <IconButton
                      icon="trash"
                      tone="danger"
                      size="sm"
                      label={t('structure.remove', { name: level.name || index + 1, defaultValue: 'Remove {{name}}' })}
                      onClick={() => removeLevel(level)}
                    />
                  </div>
                  {(error || level.memberCount > 0) && (
                    <p
                      className={cn(
                        'basis-full pl-7 text-xs',
                        error ? 'font-medium text-red-600 dark:text-red-400' : 'text-gray-400 dark:text-gray-500'
                      )}
                    >
                      {error ?? t('structure.memberCount', { count: level.memberCount })}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        <Button size="sm" icon="plus" onClick={addLevel}>
          {t('structure.addLevel', 'Level')}
        </Button>
      </section>

      <Modal
        isOpen={!!removal}
        type="warning"
        title={t('structure.removeTitle', { name: removal?.title, defaultValue: 'Remove {{name}}?' })}
        message={
          removal?.members
            ? t('structure.removeMembers', { count: removal.members })
            : t('structure.removeChildren', 'Everything under it is removed too.')
        }
        confirmText={t('structure.removeConfirm', 'Remove')}
        cancelText={t('common.cancel', 'Cancel')}
        onConfirm={() => removal?.apply()}
        onCancel={() => setRemoval(null)}
        showToast={false}
      />
    </div>
  );
};

export default StructureEditor;
