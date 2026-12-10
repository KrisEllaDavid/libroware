/**
 * Importing members from a list: which column holds what, what each row will
 * do, and the first passwords [D4].
 *
 * A row is matched to someone already known by matricule, else by email, so
 * importing the same list twice updates people rather than duplicating them.
 * A matched member is updated with what the row says; an empty cell never
 * clears anything. Staff accounts (librarians, admins) are never changed by
 * an import, and nobody in the recycle bin is brought back by one.
 *
 * Everything here only reads: `planMembers` is the dry run the admin sees,
 * and the run (run.ts) follows the same plan.
 */

import { randomInt } from "node:crypto";
import type { AcademicLevel, AcademicUnit, Gender, MemberCategory, Prisma, User } from "@prisma/client";
import type { DbTx } from "../../db.js";
import { EMAIL_REGEX } from "../../graphql/resolvers/user.js";
import { type MemberRecordInput, memberRecord, normaliseMatricule } from "../memberRecord.js";
import { normaliseHeading } from "./read.js";

// ── Fields ───────────────────────────────────────────────────────────────────

export const MEMBER_FIELDS = [
  "FULL_NAME",
  "LAST_NAME",
  "FIRST_NAME",
  "MATRICULE",
  "EMAIL",
  "PHONE",
  "GENDER",
  "NATIONALITY",
  "CATEGORY",
  "UNIT",
  "LEVEL",
  "POSITION",
  "ORGANISATION",
  "ID_NUMBER",
  "BIRTH_DATE",
] as const;
export type MemberField = (typeof MEMBER_FIELDS)[number];
export const isMemberField = (v: unknown): v is MemberField => MEMBER_FIELDS.includes(v as MemberField);

/** Headings each field goes by in lists, in English and French, as normaliseHeading gives them. */
const HEADINGS: Record<MemberField, string[]> = {
  FULL_NAME: [
    "noms et prenoms", "nom et prenoms", "nom et prenom", "noms et prenom", "nom et prenom s", "noms et prenom s",
    "noms prenoms", "nom prenom", "nom prenoms", "nom complet", "noms", "full name", "name", "names",
    "student name", "nom de l etudiant", "nom de l eleve", "identite",
  ],
  LAST_NAME: ["nom", "nom de famille", "last name", "lastname", "surname", "family name"],
  FIRST_NAME: ["prenom", "prenoms", "prenom s", "first name", "firstname", "given name", "given names", "forename", "other names"],
  MATRICULE: [
    "matricule", "matricules", "mat", "n matricule", "no matricule", "num matricule", "numero matricule",
    "numero de matricule", "matricule etudiant", "student id", "student number", "registration number",
    "reg number", "reg no", "staff id", "staff number", "id",
  ],
  EMAIL: ["email", "e mail", "mail", "courriel", "adresse email", "adresse e mail", "adresse mail", "email address"],
  PHONE: [
    "telephone", "tel", "phone", "phone number", "mobile", "portable", "numero de telephone", "n telephone",
    "contact", "cellulaire", "whatsapp",
  ],
  GENDER: ["sexe", "genre", "gender", "sex"],
  NATIONALITY: ["nationalite", "nationality", "pays", "country", "pays d origine"],
  CATEGORY: ["categorie", "category", "type", "statut", "status", "profil", "type de membre", "member type"],
  UNIT: [
    "filiere", "specialite", "programme", "program", "parcours", "option", "field of study", "major",
    "formation", "mention", "departement", "department", "faculte", "faculty", "ecole", "school", "service",
  ],
  LEVEL: ["niveau", "level", "classe", "class", "annee", "year", "annee d etude", "year of study", "cycle"],
  POSITION: ["poste", "fonction", "position", "job title", "titre", "title", "grade", "qualite"],
  ORGANISATION: ["organisation", "organization", "etablissement", "etablissement d origine", "entreprise", "company", "institution"],
  ID_NUMBER: [
    "cni", "n cni", "numero cni", "piece d identite", "numero piece d identite", "id card", "id number",
    "passport", "passeport", "national id",
  ],
  BIRTH_DATE: [
    "date de naissance", "date naissance", "ne le", "nee le", "ne e le", "date of birth", "birth date",
    "birthdate", "dob", "annee de naissance", "birth year", "naissance",
  ],
};

/** How well a heading names a field: 3 exactly, 1 when it contains one of its names, else 0. */
function headingScore(heading: string, field: MemberField): { score: number; length: number } {
  let best = { score: 0, length: 0 };
  for (const name of HEADINGS[field]) {
    if (heading === name) return { score: 3, length: name.length };
    // Short names ("id", "tel", "nom") only count on their own.
    if (name.length >= 4 && ` ${heading} `.includes(` ${name} `) && name.length > best.length) {
      best = { score: 1, length: name.length };
    }
  }
  return best;
}

/** Whether a cell reads as a column heading: to find the heading row. */
export const looksLikeHeading = (cell: string): boolean => {
  const heading = normaliseHeading(cell);
  return MEMBER_FIELDS.some((field) => headingScore(heading, field).score > 0);
};

/**
 * A field for each column: what the admin chose last time for that heading,
 * else the best-named field. Each field goes to one column at most.
 */
export function suggestMapping(headers: string[], memory: Map<string, string>): (MemberField | null)[] {
  const mapping: (MemberField | null)[] = headers.map(() => null);
  const taken = new Set<MemberField>();
  const decided = new Set<number>();
  headers.forEach((header, column) => {
    const remembered = memory.get(normaliseHeading(header));
    if (remembered === undefined) return;
    decided.add(column);
    if (isMemberField(remembered) && !taken.has(remembered)) {
      mapping[column] = remembered;
      taken.add(remembered);
    }
  });
  const candidates: { column: number; field: MemberField; score: number; length: number }[] = [];
  headers.forEach((header, column) => {
    if (decided.has(column)) return;
    const heading = normaliseHeading(header);
    for (const field of MEMBER_FIELDS) {
      const { score, length } = headingScore(heading, field);
      if (score) candidates.push({ column, field, score, length });
    }
  });
  candidates.sort((a, b) => b.score - a.score || b.length - a.length || a.column - b.column);
  for (const c of candidates) {
    if (mapping[c.column] || taken.has(c.field)) continue;
    mapping[c.column] = c.field;
    taken.add(c.field);
  }
  // A full name and separate names together: the separate ones win.
  if (taken.has("FULL_NAME") && taken.has("LAST_NAME") && taken.has("FIRST_NAME")) {
    mapping[mapping.indexOf("FULL_NAME")] = null;
  }
  return mapping;
}

// ── Options ──────────────────────────────────────────────────────────────────

export type PasswordMode = "RANDOM" | "PATTERN";

export interface MemberImportOptions {
  /** For rows that do not say. */
  category: MemberCategory;
  passwordMode: PasswordMode;
  passwordPattern: string;
  /** Switch off the students missing from this list (year rollover). */
  rollover: boolean;
  /** Set when the admin started the import having confirmed the rollover. */
  rolloverConfirmed?: boolean;
}

export const DEFAULT_OPTIONS: MemberImportOptions = {
  category: "STUDENT",
  passwordMode: "RANDOM",
  passwordPattern: "{MATRICULE}-{RANDOM4}",
  rollover: false,
};

export function readOptions(json: unknown): MemberImportOptions {
  const o = (json && typeof json === "object" ? json : {}) as Partial<MemberImportOptions>;
  return { ...DEFAULT_OPTIONS, ...o };
}

const TOKENS = ["MATRICULE", "LASTNAME", "FIRSTNAME", "INITIALS", "BIRTHYEAR", "YEAR", "RANDOM4"] as const;
type Token = (typeof TOKENS)[number];
const TOKEN = /\{([A-Z0-9]+)\}/g;

/**
 * Whether a password rule can be used, and how hard its passwords are to
 * guess: matricules and names are known to classmates; a birth year to fewer.
 */
export function checkPattern(pattern: string): {
  error: string | null;
  strength: "SAME_FOR_ALL" | "GUESSABLE" | "WEAK" | "OK";
} {
  const p = pattern.trim();
  if (!p) return { error: "Write the password rule, or choose random passwords.", strength: "OK" };
  if (p.length > 60) return { error: "The password rule is too long (60 characters at most).", strength: "OK" };
  const used = [...p.matchAll(TOKEN)].map((m) => m[1]!);
  const unknown = used.find((t) => !TOKENS.includes(t as Token));
  if (unknown) return { error: `{${unknown}} is not one of the parts a rule can use.`, strength: "OK" };
  if (/[{}]/.test(p.replace(TOKEN, ""))) return { error: "A part of the rule is missing a { or a }.", strength: "OK" };
  const personal = used.some((t) => t !== "YEAR");
  const strength = used.includes("RANDOM4")
    ? "OK"
    : used.includes("BIRTHYEAR")
      ? "WEAK"
      : personal
        ? "GUESSABLE"
        : "SAME_FOR_ALL";
  return { error: null, strength };
}

// ── Passwords ────────────────────────────────────────────────────────────────

/** No 0/O, 1/l/I: read off a printed slip without mistakes. */
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const randomChars = (n: number) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** Letters and digits only, accents dropped: typed on any keyboard. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]/g, "");

export interface PasswordPerson {
  firstName: string;
  lastName: string;
  matricule: string | null;
  birthYear: string | null;
}

/** The parts of a rule this person has no value for. */
function missingParts(pattern: string, person: PasswordPerson): Token[] {
  const values = tokenValues(person, "0000");
  return [...pattern.matchAll(TOKEN)].map((m) => m[1] as Token).filter((t) => !values[t]);
}

function tokenValues(person: PasswordPerson, random4: string): Record<Token, string> {
  const first = plain(person.firstName.split(" ")[0] ?? "");
  return {
    MATRICULE: person.matricule ?? "",
    LASTNAME: plain(person.lastName).toUpperCase(),
    FIRSTNAME: first ? first[0]!.toUpperCase() + first.slice(1).toLowerCase() : "",
    INITIALS: (plain(person.firstName).slice(0, 1) + plain(person.lastName).slice(0, 1)).toUpperCase(),
    BIRTHYEAR: person.birthYear ?? "",
    YEAR: String(new Date().getFullYear()),
    RANDOM4: random4,
  };
}

/** A first password for this person, by the import's rule. */
export function makePassword(options: MemberImportOptions, person: PasswordPerson): string {
  if (options.passwordMode === "RANDOM") return `${randomChars(4)}-${randomChars(4)}`;
  const values = tokenValues(person, String(randomInt(10_000)).padStart(4, "0"));
  return options.passwordPattern.trim().replace(TOKEN, (_, t: Token) => values[t]);
}

// ── Reading a row ────────────────────────────────────────────────────────────

export type Severity = "ERROR" | "WARNING" | "INFO";
export interface RowMessage {
  field: MemberField | null;
  severity: Severity;
  /** For the screen to say in the admin's language; `text` is the English. */
  code: string;
  text: string;
  value?: string;
}

const msg = (field: MemberField | null, severity: Severity, code: string, text: string, value?: string): RowMessage => ({
  field,
  severity,
  code,
  text,
  ...(value !== undefined && { value }),
});

const fold = (text: string) => normaliseHeading(text);

const GENDERS: Record<string, Gender> = {
  f: "FEMALE", fem: "FEMALE", feminin: "FEMALE", female: "FEMALE", femme: "FEMALE", fille: "FEMALE", woman: "FEMALE", w: "FEMALE",
  m: "MALE", masc: "MALE", masculin: "MALE", male: "MALE", homme: "MALE", h: "MALE", garcon: "MALE", man: "MALE",
};

const CATEGORIES: Record<string, MemberCategory> = {
  etudiant: "STUDENT", etudiante: "STUDENT", etudiants: "STUDENT", student: "STUDENT", students: "STUDENT",
  eleve: "STUDENT", eleves: "STUDENT", pupil: "STUDENT",
  enseignant: "TEACHER", enseignante: "TEACHER", enseignants: "TEACHER", teacher: "TEACHER", teachers: "TEACHER",
  professeur: "TEACHER", prof: "TEACHER", lecturer: "TEACHER", "teaching staff": "TEACHER",
  personnel: "STAFF", staff: "STAFF", employe: "STAFF", employee: "STAFF", agent: "STAFF", administratif: "STAFF",
  "personnel administratif": "STAFF",
  visiteur: "VISITOR", visiteuse: "VISITOR", visitor: "VISITOR", externe: "VISITOR", guest: "VISITOR",
};

/** Country names in English and French, and the region's demonyms, to ISO codes. */
const COUNTRIES = (() => {
  const map = new Map<string, string>();
  const en = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  const fr = new Intl.DisplayNames(["fr"], { type: "region", fallback: "none" });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      for (const names of [en, fr]) {
        const name = names.of(code);
        if (name && name !== code) map.set(fold(name), code);
      }
    }
  }
  const demonyms: Record<string, string> = {
    camerounais: "CM", camerounaise: "CM", cameroonian: "CM",
    tchadien: "TD", tchadienne: "TD", chadian: "TD",
    gabonais: "GA", gabonaise: "GA", gabonese: "GA",
    centrafricain: "CF", centrafricaine: "CF",
    nigerian: "NG", nigeriane: "NG",
    "equato guineen": "GQ", "equato guineenne": "GQ",
    congolais: "CG", congolaise: "CG",
    francais: "FR", francaise: "FR", french: "FR",
    senegalais: "SN", senegalaise: "SN", ivoirien: "CI", ivoirienne: "CI",
    beninois: "BJ", beninoise: "BJ", togolais: "TG", togolaise: "TG",
    burkinabe: "BF", malien: "ML", malienne: "ML", guineen: "GN", guineenne: "GN",
  };
  for (const [name, code] of Object.entries(demonyms)) map.set(name, code);
  return map;
})();

const regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

function nationalityOf(text: string): string | null {
  const t = text.trim();
  if (/^[A-Za-z]{2}$/.test(t)) {
    const code = t.toUpperCase();
    return regionNames.of(code) ? code : null;
  }
  return COUNTRIES.get(fold(t)) ?? null;
}

/** "NKOULOU Aïcha Marie" → last name NKOULOU, first names Aïcha Marie. */
export function splitFullName(full: string): { firstName: string; lastName: string } {
  const words = full.split(" ").filter(Boolean);
  if (words.length < 2) return { lastName: words[0] ?? "", firstName: "" };
  const capital = (w: string) => /\p{L}/u.test(w) && w === w.toUpperCase() && w.replace(/[^\p{L}]/gu, "").length > 1;
  const caps = words.filter(capital);
  // The surname in capitals, wherever it stands; otherwise surname first, as French lists put it.
  if (caps.length > 0 && caps.length < words.length) {
    return { lastName: caps.join(" "), firstName: words.filter((w) => !capital(w)).join(" ") };
  }
  return { lastName: words[0]!, firstName: words.slice(1).join(" ") };
}

/** "AICHA MARIE" → "Aicha Marie": a list in capitals should not shout on screen. */
const gentleCase = (name: string) =>
  name === name.toUpperCase() && /\p{L}/u.test(name)
    ? name.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase())
    : name;

function birthYearOf(text: string): string | null {
  const t = text.trim();
  const four = t.match(/(?:^|\D)((?:19|20)\d{2})(?:\D|$)/);
  if (four) return four[1]!;
  // dd/mm/yy: a two-digit year is this century when that is not in the future.
  const two = t.match(/^\d{1,2}[/.-]\d{1,2}[/.-](\d{2})$/);
  if (two) {
    const yy = Number(two[1]);
    const thisYear = new Date().getFullYear() % 100;
    return String(yy <= thisYear ? 2000 + yy : 1900 + yy);
  }
  return null;
}

interface ReadRow {
  firstName: string;
  lastName: string;
  matricule: string | null;
  email: string | null;
  phone: string | null;
  gender: Gender | null;
  nationality: string | null;
  category: MemberCategory | null;
  unit: string | null;
  level: string | null;
  position: string | null;
  organisation: string | null;
  idNumber: string | null;
  birthYear: string | null;
  messages: RowMessage[];
}

function readRow(cells: string[], mapping: (MemberField | null)[]): ReadRow {
  const get = (field: MemberField) => {
    const column = mapping.indexOf(field);
    return column >= 0 ? (cells[column] ?? "").replace(/\s+/g, " ").trim() : "";
  };
  const messages: RowMessage[] = [];

  let firstName = get("FIRST_NAME");
  let lastName = get("LAST_NAME");
  const full = get("FULL_NAME");
  if (full && (!firstName || !lastName)) {
    const split = splitFullName(full);
    lastName ||= split.lastName;
    firstName ||= split.firstName;
  }
  firstName = gentleCase(firstName);

  let matricule: string | null = null;
  const rawMatricule = get("MATRICULE");
  if (rawMatricule) {
    try {
      matricule = normaliseMatricule(rawMatricule);
    } catch {
      messages.push(msg("MATRICULE", "ERROR", "MATRICULE_INVALID", "A matricule uses letters, digits and . _ / - only, 40 characters at most.", rawMatricule));
    }
  }

  const rawEmail = get("EMAIL");
  let email: string | null = null;
  if (rawEmail) {
    if (EMAIL_REGEX.test(rawEmail) && rawEmail.length <= 200) email = rawEmail.toLowerCase();
    else messages.push(msg("EMAIL", "ERROR", "EMAIL_INVALID", "This is not an email address.", rawEmail));
  }

  const rawPhone = get("PHONE");
  let phone: string | null = null;
  if (rawPhone) {
    const digits = rawPhone.replace(/\D/g, "").length;
    if (/^\+?[\d\s().-]+$/.test(rawPhone) && digits >= 6 && digits <= 16) phone = rawPhone;
    else messages.push(msg("PHONE", "WARNING", "PHONE_IGNORED", "Not a phone number: left out.", rawPhone));
  }

  const rawGender = get("GENDER");
  const gender = rawGender ? (GENDERS[fold(rawGender)] ?? null) : null;
  if (rawGender && !gender) messages.push(msg("GENDER", "WARNING", "GENDER_IGNORED", "Not a gender this app records: left out.", rawGender));

  const rawNationality = get("NATIONALITY");
  const nationality = rawNationality ? nationalityOf(rawNationality) : null;
  if (rawNationality && !nationality) {
    messages.push(msg("NATIONALITY", "WARNING", "NATIONALITY_IGNORED", "Not a country this app knows: left out.", rawNationality));
  }

  const rawCategory = get("CATEGORY");
  const category = rawCategory ? (CATEGORIES[fold(rawCategory)] ?? null) : null;
  if (rawCategory && !category) {
    messages.push(msg("CATEGORY", "WARNING", "CATEGORY_UNKNOWN", "Not a category: the import's default is used.", rawCategory));
  }

  const rawBirth = get("BIRTH_DATE");
  const birthYear = rawBirth ? birthYearOf(rawBirth) : null;

  return {
    firstName,
    lastName,
    matricule,
    email,
    phone,
    gender,
    nationality,
    category,
    unit: get("UNIT") || null,
    level: get("LEVEL") || null,
    position: get("POSITION") || null,
    organisation: get("ORGANISATION") || null,
    idNumber: get("ID_NUMBER") || null,
    birthYear,
    messages,
  };
}

// ── The plan ─────────────────────────────────────────────────────────────────

export type Outcome = "CREATE" | "UPDATE" | "UNCHANGED" | "ERROR" | "EXCLUDED";

export interface PlannedRow {
  index: number;
  outcome: Outcome;
  /** The member this row matched, if any (whatever the outcome). */
  memberId: string | null;
  firstName: string;
  lastName: string;
  matricule: string | null;
  email: string | null;
  category: MemberCategory;
  messages: RowMessage[];
  /** For an update: the fields that change. */
  changes: MemberField[];
  /** What to write; set for CREATE (without the password) and UPDATE. */
  data: Prisma.UserUncheckedCreateInput | Prisma.UserUncheckedUpdateInput | null;
  person: PasswordPerson;
}

export interface MembersPlan {
  rows: PlannedRow[];
  counts: Record<Outcome, number>;
  /** Students the rollover would switch off (a sample, and how many). */
  rollover: { sample: Pick<User, "id" | "firstName" | "lastName" | "matricule">[]; count: number };
  passwordStrength: ReturnType<typeof checkPattern>["strength"] | null;
}

/** Which record keys stand for which field, to say what an update changes. */
const KEY_FIELDS: Record<string, MemberField> = {
  firstName: "FIRST_NAME",
  lastName: "LAST_NAME",
  email: "EMAIL",
  matricule: "MATRICULE",
  phone: "PHONE",
  gender: "GENDER",
  nationality: "NATIONALITY",
  category: "CATEGORY",
  unitId: "UNIT",
  fieldOfStudy: "UNIT",
  department: "UNIT",
  levelId: "LEVEL",
  level: "LEVEL",
  position: "POSITION",
  organisation: "ORGANISATION",
  idNumber: "ID_NUMBER",
};

type Unit = Pick<AcademicUnit, "id" | "kind" | "name" | "code">;
type Level = Pick<AcademicLevel, "id" | "name">;
type Known = Pick<
  User,
  | "id" | "email" | "firstName" | "lastName" | "role" | "deletedAt" | "inactiveAt" | "category" | "matricule"
  | "gender" | "nationality" | "phone" | "level" | "fieldOfStudy" | "department" | "position" | "organisation"
  | "idNumber" | "unitId" | "levelId"
>;

/** A unit or level named in the list, if the institution's structure has exactly one by that name or code. */
function matcher<T extends { id: string; name: string; code?: string | null }>(items: T[]) {
  const byKey = new Map<string, T[]>();
  for (const item of items) {
    for (const key of new Set([fold(item.name), fold(item.name).replace(/ /g, ""), item.code ? fold(item.code) : ""])) {
      if (!key) continue;
      byKey.set(key, [...(byKey.get(key) ?? []), item]);
    }
  }
  return (text: string, allow: (item: T) => boolean = () => true): T | "AMBIGUOUS" | null => {
    const found = [
      ...new Set([...(byKey.get(fold(text)) ?? []), ...(byKey.get(fold(text).replace(/ /g, "")) ?? [])]),
    ].filter(allow);
    return found.length === 1 ? found[0]! : found.length > 1 ? "AMBIGUOUS" : null;
  };
}

export interface PlanInput {
  rows: string[][];
  /** Each row's line in the sheet, to point at the other row of a duplicate. */
  lines: number[];
  mapping: (MemberField | null)[];
  excluded: number[];
  options: MemberImportOptions;
}

export async function planMembers(db: DbTx, job: PlanInput): Promise<MembersPlan> {
  const { mapping, options } = job;
  const excluded = new Set(job.excluded);
  const read = job.rows.map((cells) => readRow(cells, mapping));

  const [units, levels] = await Promise.all([
    db.academicUnit.findMany({ select: { id: true, kind: true, name: true, code: true } }),
    db.academicLevel.findMany({ select: { id: true, name: true } }),
  ]);
  const findUnit = matcher<Unit>(units);
  const findLevel = matcher<Level>(levels);

  const matricules = [...new Set(read.map((r) => r.matricule).filter((m): m is string => !!m))];
  const emails = [...new Set(read.map((r) => r.email).filter((e): e is string => !!e))];
  const known: Known[] =
    matricules.length || emails.length
      ? await db.user.findMany({
          where: {
            OR: [
              ...(matricules.length ? [{ matricule: { in: matricules } }] : []),
              ...(emails.length ? [{ email: { in: emails, mode: "insensitive" as const } }] : []),
            ],
          },
        })
      : [];
  const byMatricule = new Map(known.filter((u) => u.matricule).map((u) => [u.matricule!, u]));
  const byEmail = new Map(known.filter((u) => u.email).map((u) => [u.email!.toLowerCase(), u]));

  // The first row of the list with each matricule and email.
  const firstWith = new Map<string, number>();
  const counts: Record<Outcome, number> = { CREATE: 0, UPDATE: 0, UNCHANGED: 0, ERROR: 0, EXCLUDED: 0 };
  const strength = options.passwordMode === "PATTERN" ? checkPattern(options.passwordPattern).strength : null;

  const rows = read.map((r, index): PlannedRow => {
    const messages = [...r.messages];
    const error = (field: MemberField | null, code: string, text: string, value?: string) =>
      messages.push(msg(field, "ERROR", code, text, value));
    const nameOf = (u: Known) => `${u.firstName} ${u.lastName}`;

    for (const [key, field] of [
      [r.matricule ? `m:${r.matricule}` : null, "MATRICULE"],
      [r.email ? `e:${r.email}` : null, "EMAIL"],
    ] as const) {
      if (!key) continue;
      const first = firstWith.get(key);
      if (first === undefined) firstWith.set(key, index);
      else error(field, "DUPLICATE_IN_LIST", "Also on another row of this list.", String(job.lines[first] ?? first + 1));
    }

    const byM = r.matricule ? byMatricule.get(r.matricule) : undefined;
    const byE = r.email ? byEmail.get(r.email) : undefined;
    let match: Known | null = byM ?? byE ?? null;
    if (byE && match && byE.id !== match.id) {
      error("EMAIL", "EMAIL_TAKEN", "This email belongs to someone else.", nameOf(byE));
    } else if (!byM && byE && r.matricule && byE.matricule && byE.matricule !== r.matricule) {
      error("EMAIL", "EMAIL_TAKEN", "This email belongs to someone else.", nameOf(byE));
      match = null;
    }
    if (match?.deletedAt) {
      error(byM ? "MATRICULE" : "EMAIL", "IN_RECYCLE_BIN", "This person is in the recycle bin: restore them first.", nameOf(match));
    } else if (match && match.role !== "USER") {
      error(null, "STAFF_ACCOUNT", "This is a staff account: imports do not change staff accounts.", nameOf(match));
    }

    const category: MemberCategory = r.category ?? match?.category ?? options.category;
    const input: MemberRecordInput = {};
    if (r.category || !match) input.category = category;
    if (r.matricule) input.matricule = r.matricule;
    if (r.gender) input.gender = r.gender;
    if (r.nationality) input.nationality = r.nationality;
    if (r.phone) input.phone = r.phone;
    if (r.position) input.position = r.position;
    if (r.organisation) input.organisation = r.organisation;
    if (r.idNumber) input.idNumber = r.idNumber;
    if (r.unit && category !== "VISITOR") {
      const staffSide = category !== "STUDENT";
      const unit = findUnit(r.unit, (u) => !staffSide || u.kind !== "PROGRAMME");
      if (unit && unit !== "AMBIGUOUS") input.unitId = unit.id;
      else {
        input.unitId = null;
        input[staffSide ? "department" : "fieldOfStudy"] = r.unit;
        if (units.length) {
          messages.push(
            unit === "AMBIGUOUS"
              ? msg("UNIT", "INFO", "UNIT_AMBIGUOUS", "Several units have this name: kept as text.", r.unit)
              : msg("UNIT", "INFO", "UNIT_NOT_FOUND", "Not in the academic structure: kept as text.", r.unit),
          );
        }
      }
    }
    if (r.level && category === "STUDENT") {
      const level = findLevel(r.level);
      if (level && level !== "AMBIGUOUS") input.levelId = level.id;
      else {
        input.levelId = null;
        input.level = r.level;
        if (levels.length) messages.push(msg("LEVEL", "INFO", "LEVEL_NOT_FOUND", "Not among the levels: kept as text.", r.level));
      }
    }

    if (!r.lastName) error("LAST_NAME", "NAME_MISSING", "The last name is missing.");
    else if (!r.firstName) error("FIRST_NAME", "NAME_MISSING", "The first name is missing.");
    if (r.firstName.length > 100 || r.lastName.length > 100) error(null, "NAME_TOO_LONG", "The name is too long (100 characters at most).");
    if (!match && !r.matricule && !r.email && !messages.some((m) => m.field === "MATRICULE" || m.field === "EMAIL")) {
      error(null, "SIGN_IN_MISSING", "There is no matricule or email to sign in with.");
    } else if (!match && category === "STUDENT" && !r.matricule && !messages.some((m) => m.field === "MATRICULE")) {
      error("MATRICULE", "STUDENT_MATRICULE_MISSING", "A student needs a matricule.");
    }

    let data: PlannedRow["data"] = null;
    if (!messages.some((m) => m.severity === "ERROR")) {
      try {
        data = memberRecord(input, (match as User | null) ?? null);
      } catch (err) {
        error(null, "INVALID", (err as Error).message);
      }
    }

    const person: PasswordPerson = { firstName: r.firstName, lastName: r.lastName, matricule: r.matricule, birthYear: r.birthYear };
    if (!match && data && options.passwordMode === "PATTERN") {
      const missing = missingParts(options.passwordPattern, person);
      if (missing.length) {
        error(missing[0] === "BIRTHYEAR" ? "BIRTH_DATE" : null, "PASSWORD_PART_MISSING", "The password rule needs a value this row does not have.", `{${missing[0]}}`);
      } else if (makePassword(options, person).length < 8) {
        error(null, "PASSWORD_TOO_SHORT", "The password rule gives this person fewer than 8 characters.");
      }
    }

    let outcome: Outcome;
    let changes: MemberField[] = [];
    if (messages.some((m) => m.severity === "ERROR") || !data) {
      outcome = "ERROR";
      data = null;
    } else if (!match) {
      outcome = "CREATE";
      data = { ...(data as Prisma.UserUncheckedCreateInput), firstName: r.firstName, lastName: r.lastName, email: r.email, role: "USER" };
    } else {
      const update = data as Prisma.UserUncheckedUpdateInput & Record<string, unknown>;
      if (r.firstName && r.firstName !== match.firstName) update.firstName = r.firstName;
      if (r.lastName && r.lastName !== match.lastName) update.lastName = r.lastName;
      if (r.email && r.email !== match.email?.toLowerCase()) update.email = r.email;
      for (const [key, value] of Object.entries(update)) {
        if ((match as unknown as Record<string, unknown>)[key] === value) delete update[key];
      }
      changes = [...new Set(Object.keys(update).map((k) => KEY_FIELDS[k]).filter((f): f is MemberField => !!f))];
      if (match.inactiveAt) {
        update.inactiveAt = null;
        messages.push(msg(null, "INFO", "REACTIVATE", "Switched off until now: this import switches the account back on."));
      }
      outcome = Object.keys(update).length ? "UPDATE" : "UNCHANGED";
      data = outcome === "UPDATE" ? update : null;
    }
    if (excluded.has(index)) outcome = "EXCLUDED";
    counts[outcome]++;

    return {
      index,
      outcome,
      memberId: match?.id ?? null,
      firstName: r.firstName,
      lastName: r.lastName,
      matricule: r.matricule,
      email: r.email,
      category,
      messages,
      changes,
      data: outcome === "EXCLUDED" ? null : data,
      person,
    };
  });

  let rollover: MembersPlan["rollover"] = { sample: [], count: 0 };
  if (options.rollover) {
    const where = rolloverWhere(rows);
    const [sample, count] = await Promise.all([
      db.user.findMany({
        where,
        select: { id: true, firstName: true, lastName: true, matricule: true },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
        take: 20,
      }),
      db.user.count({ where }),
    ]);
    rollover = { sample, count };
  }

  return { rows, counts, rollover, passwordStrength: strength };
}

/**
 * Where the rollover applies: active students the list does not name. Anyone
 * the list names is kept, whatever their row's outcome.
 */
export function rolloverWhere(rows: PlannedRow[]): Prisma.UserWhereInput {
  const inList = rows.map((r) => r.memberId).filter((id): id is string => !!id);
  return {
    category: "STUDENT",
    role: "USER",
    deletedAt: null,
    inactiveAt: null,
    ...(inList.length && { id: { notIn: inList } }),
  };
}
