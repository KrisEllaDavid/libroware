/**
 * The record the library keeps about each person: who they are to the
 * institution (category) and the details that go with it.
 *
 *   everyone            gender, nationality, phone
 *   students            matricule, level (class), field of study
 *   teachers, staff     matricule, department, position
 *   visitors            organisation, identity document number
 *
 * Fields that do not apply to someone's category are kept empty, so a record
 * never shows a class for a visitor or an ID document for a student.
 *
 * Where the institution has entered its academic structure, a student links to
 * a programme and a level, a teacher or staff member to a department (unitId,
 * levelId); the free-text field the link stands for is then left empty.
 */

import type { Gender, MemberCategory, Prisma, User } from "@prisma/client";
import { type Ctx, userError } from "../graphql/context.js";

export const CATEGORY_FIELDS = {
  STUDENT: ["matricule", "level", "fieldOfStudy"],
  TEACHER: ["matricule", "department", "position"],
  STAFF: ["matricule", "department", "position"],
  VISITOR: ["organisation", "idNumber"],
} as const satisfies Record<MemberCategory, readonly string[]>;

type CategoryField = "matricule" | "level" | "fieldOfStudy" | "department" | "position" | "organisation" | "idNumber";
const CATEGORY_SPECIFIC: CategoryField[] = [
  "matricule",
  "level",
  "fieldOfStudy",
  "department",
  "position",
  "organisation",
  "idNumber",
];

/** The record fields of a create or update input. Left out: kept. Null or blank: cleared. */
export interface MemberRecordInput {
  category?: MemberCategory | null;
  matricule?: string | null;
  gender?: Gender | null;
  nationality?: string | null;
  phone?: string | null;
  level?: string | null;
  fieldOfStudy?: string | null;
  department?: string | null;
  position?: string | null;
  organisation?: string | null;
  idNumber?: string | null;
  unitId?: string | null;
  levelId?: string | null;
}

/** Fields only library staff may set; a member may change their own phone. */
export const STAFF_ONLY_FIELDS = [
  "category",
  "gender",
  "nationality",
  ...CATEGORY_SPECIFIC,
  "unitId",
  "levelId",
] as const satisfies readonly (keyof MemberRecordInput)[];

const LABELS: Record<CategoryField, string> = {
  matricule: "The matricule",
  level: "The class",
  fieldOfStudy: "The field of study",
  department: "The department",
  position: "The position",
  organisation: "The organisation",
  idNumber: "The ID document number",
};

/** Trimmed, inner spaces collapsed; blank is null. */
function text(value: string | null, label: string, max = 120): string | null {
  const v = value?.trim().replace(/\s+/g, " ") ?? "";
  if (!v) return null;
  if (v.length > max) throw userError(`${label} is too long (${max} characters at most)`);
  return v;
}

/** Upper-case, without spaces: "17a 123 fs" and "17A123FS" are the same student. */
export function normaliseMatricule(value: string | null | undefined): string | null {
  const v = value?.replace(/\s+/g, "").toUpperCase() ?? "";
  if (!v) return null;
  if (!/^[A-Z0-9][A-Z0-9._/-]{0,39}$/.test(v)) {
    throw userError("A matricule uses letters, digits and . _ / - only, 40 characters at most");
  }
  return v;
}

function phone(value: string | null): string | null {
  const v = value?.trim().replace(/\s+/g, " ") ?? "";
  if (!v) return null;
  const digits = v.replace(/\D/g, "").length;
  if (!/^\+?[\d\s().-]+$/.test(v) || digits < 6 || digits > 16) {
    throw userError("Enter a phone number in digits, with + in front for an international number");
  }
  return v;
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

function nationality(value: string | null): string | null {
  const v = value?.trim().toUpperCase() ?? "";
  if (!v) return null;
  if (!/^[A-Z]{2}$/.test(v) || !regionNames.of(v)) throw userError("Choose a nationality from the list");
  return v;
}

/**
 * The record fields to write, checked. `existing` is the person as stored
 * (null when creating). Throws a user error on anything invalid.
 */
export function memberRecord(input: MemberRecordInput, existing: User | null) {
  const category: MemberCategory = input.category ?? existing?.category ?? "STUDENT";
  const applies: readonly string[] = CATEGORY_FIELDS[category];
  const data: Prisma.UserUncheckedUpdateInput & { matricule?: string | null } = { category };

  if (input.gender !== undefined) data.gender = input.gender;
  if (input.nationality !== undefined) data.nationality = nationality(input.nationality);
  if (input.phone !== undefined) data.phone = phone(input.phone);

  for (const field of CATEGORY_SPECIFIC) {
    if (!applies.includes(field)) {
      if (existing?.[field] != null || !existing) data[field] = null;
      continue;
    }
    const value = input[field];
    if (value === undefined) continue;
    data[field] = field === "matricule" ? normaliseMatricule(value) : text(value, LABELS[field]);
  }

  // Links to the academic structure: a unit for everyone but visitors, a level
  // for students. A link replaces the free text it stands for.
  const links = { unitId: category !== "VISITOR", levelId: category === "STUDENT" };
  for (const field of ["unitId", "levelId"] as const) {
    if (!links[field]) {
      if (existing?.[field] != null || !existing) data[field] = null;
    } else if (input[field] !== undefined) {
      data[field] = input[field] || null;
    }
  }
  const unitId = data.unitId !== undefined ? data.unitId : (existing?.unitId ?? null);
  if (unitId) data[category === "STUDENT" ? "fieldOfStudy" : "department"] = null;
  const levelId = data.levelId !== undefined ? data.levelId : (existing?.levelId ?? null);
  if (levelId) data.level = null;

  // Students are known by their matricule. Accounts made before records existed
  // may lack one; they can still be edited, but no student loses theirs.
  const matricule = data.matricule !== undefined ? data.matricule : (existing?.matricule ?? null);
  const legacy = existing?.category === "STUDENT" && existing.matricule === null;
  if (category === "STUDENT" && !matricule && !legacy) throw userError("A student needs a matricule");

  return data;
}

/** Throws if another person (deleted ones included) already has this matricule. */
export async function checkMatriculeFree(
  prisma: Ctx["prisma"],
  matricule: string | null | undefined,
  exceptId: string | null,
): Promise<void> {
  if (!matricule) return;
  const other = await prisma.user.findFirst({
    where: { matricule, ...(exceptId && { NOT: { id: exceptId } }) },
    select: { firstName: true, lastName: true, deletedAt: true },
  });
  if (other) {
    const where = other.deletedAt ? " (in the recycle bin)" : "";
    throw userError(`${other.firstName} ${other.lastName}${where} already has the matricule ${matricule}`);
  }
}
