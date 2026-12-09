/**
 * The institution's academic structure: faculties (or schools), departments and
 * programmes as a tree, and an ordered list of levels. Members link to a unit
 * and a level; imports and reports read the tree.
 *
 *   faculty      holds departments and programmes
 *   department   holds programmes
 *   programme    holds nothing
 *
 * Any kind may stand at the top, for institutions without faculties. The whole
 * structure is edited as one draft (in the setup wizard and in Settings) and
 * saved in one go by saveStructure(). It is small and read with every member
 * record, so it is cached like the loan rules.
 */

import type { AcademicLevel, AcademicUnit, Prisma, UnitKind } from "@prisma/client";
import type { DbTx } from "../db.js";
import { userError } from "../graphql/context.js";

export interface Structure {
  units: AcademicUnit[];
  levels: AcademicLevel[];
  unitsById: Map<string, AcademicUnit>;
  levelsById: Map<string, AcademicLevel>;
}

export const STRUCTURE_LIMITS = { units: 1000, levels: 60, name: 120, levelName: 60, code: 20 } as const;

/** Parents come before their children in this order. */
const DEPTH: Record<UnitKind, number> = { FACULTY: 0, DEPARTMENT: 1, PROGRAMME: 2 };
const HOLDS: Record<UnitKind, UnitKind[]> = {
  FACULTY: ["DEPARTMENT", "PROGRAMME"],
  DEPARTMENT: ["PROGRAMME"],
  PROGRAMME: [],
};
const KIND_NAME: Record<UnitKind, string> = { FACULTY: "faculty", DEPARTMENT: "department", PROGRAMME: "programme" };

let cached: Structure | null = null;

export async function getStructure(prisma: DbTx): Promise<Structure> {
  if (!cached) {
    const order = [{ sortOrder: "asc" as const }, { name: "asc" as const }];
    const [units, levels] = await Promise.all([
      prisma.academicUnit.findMany({ orderBy: order }),
      prisma.academicLevel.findMany({ orderBy: order }),
    ]);
    cached = {
      units,
      levels,
      unitsById: new Map(units.map((u) => [u.id, u])),
      levelsById: new Map(levels.map((l) => [l.id, l])),
    };
  }
  return cached;
}

export function forgetStructure(): void {
  cached = null;
}

/** Names from the top of the tree down to the unit: ["Faculté des Sciences", "Informatique"]. */
export function unitPath(structure: Structure, id: string): string[] {
  const path: string[] = [];
  let unit = structure.unitsById.get(id);
  while (unit && path.length < 3) {
    path.unshift(unit.name);
    unit = unit.parentId ? structure.unitsById.get(unit.parentId) : undefined;
  }
  return path;
}

/** Throws unless the unit and level a member is linked to exist. */
export async function checkAcademicLinks(prisma: DbTx, data: { unitId?: unknown; levelId?: unknown }): Promise<void> {
  if (typeof data.unitId !== "string" && typeof data.levelId !== "string") return;
  const structure = await getStructure(prisma);
  if (typeof data.unitId === "string" && !structure.unitsById.has(data.unitId)) {
    throw userError("Choose a faculty, department or programme from the list");
  }
  if (typeof data.levelId === "string" && !structure.levelsById.has(data.levelId)) {
    throw userError("Choose a level from the list");
  }
}

// ── Saving ──────────────────────────────────────────────────────────────────

/**
 * One unit of the draft. `key` names it within the draft, so children can point
 * at a parent that does not exist yet; `id` is set for units already saved.
 */
export interface UnitInput {
  key: string;
  id?: string | null;
  kind: UnitKind;
  name: string;
  code?: string | null;
  parentKey?: string | null;
}

export interface LevelInput {
  id?: string | null;
  name: string;
}

export interface StructureInput {
  units: UnitInput[];
  levels: LevelInput[];
}

interface CheckedUnit {
  key: string;
  id: string | null;
  kind: UnitKind;
  name: string;
  code: string | null;
  parentKey: string | null;
  sortOrder: number;
}

const clean = (value: string | null | undefined) => value?.trim().replace(/\s+/g, " ") ?? "";
const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

/**
 * Checks a draft against the rules of the tree and against what is saved
 * (`existing`), and returns it tidied. Throws a user error naming the first problem.
 */
export function checkStructure(
  input: StructureInput,
  existing: { units: AcademicUnit[]; levels: AcademicLevel[] },
): { units: CheckedUnit[]; levels: Array<{ id: string | null; name: string; sortOrder: number }> } {
  if (input.units.length > STRUCTURE_LIMITS.units) {
    throw userError(`The structure can hold ${STRUCTURE_LIMITS.units} faculties, departments and programmes at most`);
  }
  if (input.levels.length > STRUCTURE_LIMITS.levels) {
    throw userError(`There can be ${STRUCTURE_LIMITS.levels} levels at most`);
  }
  const savedUnits = new Set(existing.units.map((u) => u.id));
  const savedLevels = new Set(existing.levels.map((l) => l.id));
  const stale = () => userError("The structure was changed elsewhere while you edited it: reload the page and try again");

  const units: CheckedUnit[] = [];
  const byKey = new Map<string, CheckedUnit>();
  const ids = new Set<string>();
  input.units.forEach((u, index) => {
    const name = clean(u.name);
    if (!name) throw userError(`Every ${KIND_NAME[u.kind]} needs a name`);
    if (name.length > STRUCTURE_LIMITS.name) {
      throw userError(`"${name.slice(0, 40)}…" is too long (${STRUCTURE_LIMITS.name} characters at most)`);
    }
    const code = clean(u.code) || null;
    if (code && code.length > STRUCTURE_LIMITS.code) {
      throw userError(`The code of "${name}" is too long (${STRUCTURE_LIMITS.code} characters at most)`);
    }
    if (!u.key || byKey.has(u.key)) throw userError("Each unit in the structure needs its own key");
    if (u.id) {
      if (!savedUnits.has(u.id) || ids.has(u.id)) throw stale();
      ids.add(u.id);
    }
    const unit = { key: u.key, id: u.id ?? null, kind: u.kind, name, code, parentKey: u.parentKey || null, sortOrder: index };
    units.push(unit);
    byKey.set(u.key, unit);
  });

  const codes = new Map<string, string>();
  const siblings = new Map<string, string[]>();
  for (const unit of units) {
    if (unit.parentKey) {
      const parent = byKey.get(unit.parentKey);
      if (!parent) throw userError(`"${unit.name}" belongs to a unit that is not in the structure`);
      if (!HOLDS[parent.kind].includes(unit.kind)) {
        throw userError(
          parent.kind === "PROGRAMME"
            ? `"${parent.name}" is a programme: nothing can go under it`
            : `A ${KIND_NAME[unit.kind]} cannot go under the ${KIND_NAME[parent.kind]} "${parent.name}"`,
        );
      }
    }
    const group = siblings.get(unit.parentKey ?? "") ?? [];
    if (group.some((n) => same(n, unit.name))) {
      const where = unit.parentKey ? `under "${byKey.get(unit.parentKey)!.name}"` : "at the top of the structure";
      throw userError(`"${unit.name}" appears twice ${where}`);
    }
    group.push(unit.name);
    siblings.set(unit.parentKey ?? "", group);
    if (unit.code) {
      const other = codes.get(unit.code.toLowerCase());
      if (other) throw userError(`"${other}" and "${unit.name}" have the same code, ${unit.code}`);
      codes.set(unit.code.toLowerCase(), unit.name);
    }
  }

  const levels: Array<{ id: string | null; name: string; sortOrder: number }> = [];
  const levelIds = new Set<string>();
  input.levels.forEach((l, index) => {
    const name = clean(l.name);
    if (!name) throw userError("Every level needs a name");
    if (name.length > STRUCTURE_LIMITS.levelName) {
      throw userError(`The level "${name.slice(0, 30)}…" is too long (${STRUCTURE_LIMITS.levelName} characters at most)`);
    }
    if (levels.some((other) => same(other.name, name))) throw userError(`The level "${name}" appears twice`);
    if (l.id) {
      if (!savedLevels.has(l.id) || levelIds.has(l.id)) throw stale();
      levelIds.add(l.id);
    }
    levels.push({ id: l.id ?? null, name, sortOrder: index });
  });

  return { units, levels };
}

/**
 * Replaces the saved structure with the draft, inside the caller's transaction:
 * creates what is new, updates what changed, deletes what was left out. Members
 * of a deleted unit or level keep its name as text. Call forgetStructure() once
 * the transaction commits.
 */
export async function saveStructure(tx: DbTx, input: StructureInput): Promise<void> {
  // Two admins saving at once take turns, so neither deletes what the other just made.
  await tx.$executeRaw`LOCK TABLE "AcademicUnit", "AcademicLevel" IN SHARE ROW EXCLUSIVE MODE`;
  const existingUnits = await tx.academicUnit.findMany();
  const existingLevels = await tx.academicLevel.findMany();
  const { units, levels } = checkStructure(input, { units: existingUnits, levels: existingLevels });

  // Units: parents first, so a child can point at a parent made a moment ago.
  const idOf = new Map<string, string>();
  const saved = new Map(existingUnits.map((u) => [u.id, u]));
  for (const unit of [...units].sort((a, b) => DEPTH[a.kind] - DEPTH[b.kind])) {
    const data = {
      kind: unit.kind,
      name: unit.name,
      code: unit.code,
      parentId: unit.parentKey ? idOf.get(unit.parentKey)! : null,
      sortOrder: unit.sortOrder,
    };
    const before = unit.id ? saved.get(unit.id) : undefined;
    if (!before) {
      idOf.set(unit.key, (await tx.academicUnit.create({ data })).id);
      continue;
    }
    idOf.set(unit.key, before.id);
    const changed = (Object.keys(data) as Array<keyof typeof data>).some((k) => data[k] !== before[k]);
    if (changed) await tx.academicUnit.update({ where: { id: before.id }, data });
  }

  // Units left out: their members keep the name as text, then children go before parents.
  const kept = new Set(idOf.values());
  const removed = existingUnits.filter((u) => !kept.has(u.id)).sort((a, b) => DEPTH[b.kind] - DEPTH[a.kind]);
  for (const unit of removed) {
    await keepAsText(tx, { unitId: unit.id, category: "STUDENT" }, { fieldOfStudy: unit.name });
    await keepAsText(tx, { unitId: unit.id }, { department: unit.name });
    await tx.academicUnit.delete({ where: { id: unit.id } });
  }

  const savedLevels = new Map(existingLevels.map((l) => [l.id, l]));
  const keptLevels = new Set<string>();
  for (const level of levels) {
    const before = level.id ? savedLevels.get(level.id) : undefined;
    const data = { name: level.name, sortOrder: level.sortOrder };
    if (!before) {
      await tx.academicLevel.create({ data });
      continue;
    }
    keptLevels.add(before.id);
    if (before.name !== data.name || before.sortOrder !== data.sortOrder) {
      await tx.academicLevel.update({ where: { id: before.id }, data });
    }
  }
  for (const level of existingLevels.filter((l) => !keptLevels.has(l.id))) {
    await keepAsText(tx, { levelId: level.id }, { level: level.name });
    await tx.academicLevel.delete({ where: { id: level.id } });
  }
}

/** Unlinks the members matching `where` and writes `text` in the field the link stood for. */
function keepAsText(
  tx: DbTx,
  where: Prisma.UserWhereInput,
  text: { fieldOfStudy: string } | { department: string } | { level: string },
) {
  const unlink = "level" in text ? { levelId: null } : { unitId: null };
  return tx.user.updateMany({ where, data: { ...unlink, ...text } });
}
