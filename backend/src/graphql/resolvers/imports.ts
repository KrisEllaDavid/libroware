/**
 * The import centre (admins only): map a list's columns, check what each row
 * will do (a dry run), correct rows, then run the import in the background
 * and read its report. Uploads and downloads are plain HTTP
 * (services/imports/routes.ts).
 */

import { stat } from "node:fs/promises";
import type { ImportJob, Prisma } from "@prisma/client";
import { archivePath, archiveSize, removeArchive } from "../../services/imports/archive.js";
import { type BooksPlan, planBooks, readBookOptions } from "../../services/imports/books.js";
import { type EbooksPlan, planEbooks, readEbookOptions } from "../../services/imports/ebooks.js";
import { KINDS } from "../../services/imports/kinds.js";
import {
  checkPattern,
  type MembersPlan,
  makePassword,
  type Outcome,
  planMembers,
  readOptions,
} from "../../services/imports/members.js";
import { columnLetter, guessHeaderRow, normaliseHeading, readList, table, UnreadableList } from "../../services/imports/read.js";
import { columnMemory, usableCredentials } from "../../services/imports/routes.js";
import {
  ArchiveMissing,
  archiveEntries,
  bookPlanInput,
  claimImport,
  ebookPlanInput,
  launchImport,
  planInput,
  type ReportEntry,
  releaseImport,
} from "../../services/imports/run.js";
import { openCredentials } from "../../services/imports/secrets.js";
import { isEbookName } from "../../services/imports/zip.js";
import { type Ctx, requireAdmin, userError } from "../context.js";

const ADMINS_ONLY = "Only admins can import lists";
/** Left out of lists of imports: the file and its rows can be large. */
const HEAVY = { source: true, rows: true, report: true, credentials: true } as const;
const CATEGORIES = ["STUDENT", "TEACHER", "STAFF", "VISITOR"];
const MAX_CELL = 300;
/** Rows shown above and below the headings when choosing where they are. */
const TOP_ROWS = 12;

type JobParent = Partial<ImportJob> & Pick<ImportJob, "id"> & { hasCredentialsKnown?: boolean };

async function findJob(ctx: Ctx, id: string): Promise<ImportJob> {
  const job = await ctx.prisma.importJob.findUnique({ where: { id } });
  if (!job) throw userError("Import not found");
  return job;
}

/** The whole job, for a field a list of imports left out. */
async function full(ctx: Ctx, job: JobParent): Promise<ImportJob> {
  return job.rows !== undefined && job.source !== undefined ? (job as ImportJob) : findJob(ctx, job.id);
}

function mustBeDraft(job: ImportJob): void {
  if (job.status !== "DRAFT") throw userError("This import has started: its list can no longer be changed");
}

/** The first rows of the chosen sheet, kept for the job last asked about. */
let topRowsCache: { key: string; rows: string[][]; lines: number[] } | null = null;

/** The first rows of a job's sheet, read again from its file, with their lines in the sheet. */
async function topOf(ctx: Ctx, job: JobParent): Promise<{ rows: string[][]; lines: number[] }> {
  const whole = await full(ctx, job);
  const key = `${whole.id}:${whole.sheet}:${whole.updatedAt.getTime()}`;
  if (topRowsCache?.key !== key) {
    let sheet: { rows: string[][]; lines: number[] } | undefined;
    try {
      sheet = readList(whole.source)[whole.sheet];
    } catch {
      sheet = undefined;
    }
    const count = Math.max(TOP_ROWS, whole.headerRow + 4);
    topRowsCache = { key, rows: sheet?.rows.slice(0, count) ?? [], lines: sheet?.lines.slice(0, count) ?? [] };
  }
  return topRowsCache;
}

type PreviewParent = { job: ImportJob } & (
  | { kind: "MEMBERS"; plan: MembersPlan }
  | { kind: "BOOKS"; plan: BooksPlan }
  | { kind: "EBOOKS"; plan: EbooksPlan }
);

/** The files of an e-books import's ZIP, or what to tell the admin when it is gone. */
async function filesOf(job: ImportJob) {
  try {
    return await archiveEntries(job.id);
  } catch (err) {
    if (err instanceof ArchiveMissing) throw userError(err.message);
    throw err;
  }
}

/** What the rows of an import will do: the dry run. */
async function planOf(ctx: Ctx, job: ImportJob): Promise<PreviewParent> {
  if (job.kind === "EBOOKS") return { job, kind: "EBOOKS", plan: await planEbooks(ctx.prisma, ebookPlanInput(job, await filesOf(job))) };
  return job.kind === "BOOKS"
    ? { job, kind: "BOOKS", plan: await planBooks(ctx.prisma, bookPlanInput(job)) }
    : { job, kind: "MEMBERS", plan: await planMembers(ctx.prisma, planInput(job)) };
}

/** How many e-books a ZIP holds (null once it is gone), kept while the ZIP is unchanged: the job is asked for often. */
const fileCounts = new Map<string, { mtime: number; files: number }>();
async function ebookCount(jobId: string): Promise<number | null> {
  const info = await stat(archivePath(jobId)).catch(() => null);
  if (!info) {
    fileCounts.delete(jobId);
    return null;
  }
  const known = fileCounts.get(jobId);
  if (known?.mtime === info.mtimeMs) return known.files;
  const files = (await archiveEntries(jobId).catch(() => [])).filter((e) => isEbookName(e.name)).length;
  fileCounts.set(jobId, { mtime: info.mtimeMs, files });
  return files;
}

const rowsWith = <R extends { outcome: Outcome }>(rows: R[], outcome?: Outcome | null) =>
  outcome ? rows.filter((r) => r.outcome === outcome) : rows;

export const importResolvers = {
  Query: {
    importJobs: async (_: unknown, { take }: { take?: number | null }, ctx: Ctx) => {
      requireAdmin(ctx, ADMINS_ONLY);
      const jobs = await ctx.prisma.importJob.findMany({
        orderBy: { createdAt: "desc" },
        take: Math.min(Math.max(take ?? 20, 1), 100),
        omit: HEAVY,
      });
      const withCredentials = new Set(
        (
          await ctx.prisma.importJob.findMany({
            where: { id: { in: jobs.map((j) => j.id) }, credentials: { not: null } },
            select: { id: true },
          })
        ).map((j) => j.id),
      );
      return jobs.map((j) => ({ ...j, hasCredentialsKnown: withCredentials.has(j.id) }));
    },

    importJob: (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireAdmin(ctx, ADMINS_ONLY);
      return ctx.prisma.importJob.findUnique({ where: { id } });
    },

    importPreview: async (_: unknown, { id }: { id: string }, ctx: Ctx): Promise<PreviewParent> => {
      requireAdmin(ctx, ADMINS_ONLY);
      return planOf(ctx, await findJob(ctx, id));
    },

    importReport: async (
      _: unknown,
      { id, result, skip, take }: { id: string; result?: string | null; skip?: number | null; take?: number | null },
      ctx: Ctx,
    ) => {
      requireAdmin(ctx, ADMINS_ONLY);
      const job = await ctx.prisma.importJob.findUnique({ where: { id }, select: { report: true, lines: true } });
      if (!job) throw userError("Import not found");
      const entries = ((job.report as ReportEntry[] | null) ?? []).filter((e) => !result || e.result === result);
      const from = Math.max(skip ?? 0, 0);
      return entries
        .slice(from, from + Math.min(Math.max(take ?? 50, 1), 200))
        .map((e) => ({ ...e, line: job.lines[e.index] ?? e.index + 1 }));
    },

    importCredentials: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireAdmin(ctx, ADMINS_ONLY);
      const job = await ctx.prisma.importJob.findUnique({ where: { id }, select: { credentials: true } });
      if (!job) throw userError("Import not found");
      if (!job.credentials) return [];
      const list = openCredentials(job.credentials);
      if (!list) throw userError("These passwords can no longer be read: the server's secret has changed");
      return (await usableCredentials(ctx.prisma, list)).map(({ member, password }) => ({
        memberId: member.id,
        firstName: member.firstName,
        lastName: member.lastName,
        matricule: member.matricule,
        email: member.email,
        category: member.category,
        unit: member.unit?.name ?? member.fieldOfStudy ?? member.department ?? null,
        level: member.academicLevel?.name ?? member.level ?? null,
        password,
        expiresAt: member.passwordExpiresAt,
      }));
    },
  },

  Mutation: {
    chooseImportSheet: async (
      _: unknown,
      { id, sheet, headerRow: asked }: { id: string; sheet: number; headerRow?: number | null },
      ctx: Ctx,
    ) => {
      requireAdmin(ctx, ADMINS_ONLY);
      const job = await findJob(ctx, id);
      mustBeDraft(job);
      let sheets;
      try {
        sheets = readList(job.source);
      } catch (err) {
        if (err instanceof UnreadableList) throw userError(err.message);
        throw err;
      }
      const chosen = sheets[sheet];
      if (!chosen || chosen.rows.length === 0) throw userError("This sheet is empty");
      const rules = KINDS[job.kind];
      const headerRow = asked ?? guessHeaderRow(chosen.rows, rules.looksLikeHeading);
      if (!Number.isInteger(headerRow) || headerRow < 0 || headerRow >= Math.min(chosen.rows.length, 30)) {
        throw userError("Choose a row among the first ones of the sheet");
      }
      let found;
      try {
        found = table(chosen, headerRow);
      } catch (err) {
        if (err instanceof UnreadableList) throw userError(err.message);
        throw err;
      }
      return ctx.prisma.importJob.update({
        where: { id },
        data: {
          sheet,
          headerRow,
          headers: found.headers,
          rows: found.rows,
          lines: found.lines,
          excluded: [],
          mapping: rules.suggestMapping(found.headers, await columnMemory(ctx.prisma, job.kind)) as Prisma.InputJsonValue,
          total: found.rows.length,
        },
      });
    },

    mapImportColumns: async (
      _: unknown,
      {
        id,
        mapping,
        options,
        bookOptions,
        ebookOptions,
      }: {
        id: string;
        mapping: (string | null)[];
        options?: { category: string; passwordMode: string; passwordPattern: string; rollover: boolean } | null;
        bookOptions?: { rowsAre: string; copies: string } | null;
        ebookOptions?: { access: string; watermark: boolean } | null;
      },
      ctx: Ctx,
    ) => {
      requireAdmin(ctx, ADMINS_ONLY);
      const job = await findJob(ctx, id);
      mustBeDraft(job);
      const rules = KINDS[job.kind];
      const headers = job.headers as string[];
      if (mapping.length !== headers.length) throw userError("Give a field, or none, for every column");
      const seen = new Set<string>();
      const fields = mapping.map((f) => {
        if (f === null || f === "") return null;
        if (!rules.isField(f)) throw userError(`${f} is not a field ${rules.noun} are imported into`);
        if (seen.has(f)) throw userError("The same field is chosen for two columns");
        seen.add(f);
        return f;
      });

      let next: object;
      if (job.kind === "EBOOKS") {
        if (!ebookOptions) throw userError("Give the options of an e-books import");
        next = readEbookOptions(ebookOptions);
      } else if (job.kind === "BOOKS") {
        if (!bookOptions) throw userError("Give the options of a books import");
        next = readBookOptions(bookOptions);
      } else {
        if (!options) throw userError("Give the options of a members import");
        if (!CATEGORIES.includes(options.category)) throw userError("Choose a category");
        const pattern = options.passwordPattern.trim();
        if (options.passwordMode === "PATTERN") {
          const { error } = checkPattern(pattern);
          if (error) throw userError(error);
        }
        const current = readOptions(job.options);
        next = {
          ...current,
          category: options.category,
          passwordMode: options.passwordMode === "PATTERN" ? "PATTERN" : "RANDOM",
          passwordPattern: pattern || current.passwordPattern,
          rollover: !!options.rollover,
        };
      }

      // Remembered for the next list with these headings ("" for a column left out).
      await Promise.all(
        headers.map((header, column) => {
          const heading = normaliseHeading(header);
          if (!heading || /^[a-z]{1,2}$/.test(heading)) return null; // a bare column letter says nothing
          const field = fields[column] ?? "";
          return ctx.prisma.importColumn.upsert({
            where: { kind_heading: { kind: job.kind, heading } },
            create: { kind: job.kind, heading, field },
            update: { field },
          });
        }),
      );
      return ctx.prisma.importJob.update({
        where: { id },
        data: { mapping: fields, options: next as Prisma.InputJsonValue },
      });
    },

    editImportRow: async (
      _: unknown,
      {
        id,
        index,
        cells,
        excluded,
      }: { id: string; index: number; cells?: { column: number; value: string }[] | null; excluded?: boolean | null },
      ctx: Ctx,
    ) => {
      requireAdmin(ctx, ADMINS_ONLY);
      const job = await findJob(ctx, id);
      mustBeDraft(job);
      const rows = job.rows as string[][];
      const row = rows[index];
      if (!row) throw userError("This row is not in the list");
      for (const { column, value } of cells ?? []) {
        if (!Number.isInteger(column) || column < 0 || column >= row.length) throw userError("This column is not in the list");
        const text = value.replace(/\s+/g, " ").trim();
        if (text.length > MAX_CELL) throw userError(`A cell can hold ${MAX_CELL} characters at most`);
        row[column] = text;
      }
      const left = new Set(job.excluded);
      if (excluded === true) left.add(index);
      if (excluded === false) left.delete(index);
      return ctx.prisma.importJob.update({
        where: { id },
        data: { rows, excluded: [...left].sort((a, b) => a - b) },
      });
    },

    startImport: async (_: unknown, { id, confirmRollover }: { id: string; confirmRollover?: boolean | null }, ctx: Ctx) => {
      const { userId } = requireAdmin(ctx, ADMINS_ONLY);
      const job = await findJob(ctx, id);
      if (job.status !== "DRAFT" && job.status !== "FAILED") throw userError("This import has already run");
      const rollover = job.kind === "MEMBERS" && readOptions(job.options).rollover;
      if (rollover && !confirmRollover) {
        throw userError("Confirm that the students missing from this list are switched off");
      }
      if (job.kind === "EBOOKS" && (await archiveSize(job.id)) === null) {
        throw userError("The ZIP of this import is no longer on the server. Delete this import and upload the ZIP again.");
      }
      if (job.status === "DRAFT") {
        const { plan } = await planOf(ctx, job);
        if (plan.counts.CREATE + plan.counts.UPDATE === 0 && !rollover) {
          throw userError("Nothing to import: every row is up to date, left out, or has an error");
        }
      }
      if (!claimImport(id)) throw userError("Another import is running. Start this one when it has finished");
      try {
        const started = await ctx.prisma.importJob.update({
          where: { id },
          data: {
            status: "RUNNING",
            startedAt: job.startedAt ?? new Date(),
            finishedAt: null,
            error: null,
            ...(job.kind === "MEMBERS" && {
              options: { ...readOptions(job.options), rolloverConfirmed: rollover } as Prisma.InputJsonValue,
            }),
          },
        });
        launchImport(ctx.prisma, id, userId);
        return started;
      } catch (err) {
        releaseImport(id);
        throw err;
      }
    },

    forgetImportCredentials: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireAdmin(ctx, ADMINS_ONLY);
      await findJob(ctx, id);
      return ctx.prisma.importJob.update({ where: { id }, data: { credentials: null } });
    },

    deleteImport: async (_: unknown, { id }: { id: string }, ctx: Ctx) => {
      requireAdmin(ctx, ADMINS_ONLY);
      const job = await ctx.prisma.importJob.findUnique({ where: { id }, select: { status: true, kind: true } });
      if (!job) throw userError("Import not found");
      if (job.status === "RUNNING") throw userError("This import is running. Delete it once it has finished");
      await ctx.prisma.importJob.delete({ where: { id } });
      if (job.kind === "EBOOKS") await removeArchive(id);
      return true;
    },
  },

  ImportJob: {
    topRows: async (job: JobParent, _: unknown, ctx: Ctx) => (await topOf(ctx, job)).rows,
    topLines: async (job: JobParent, _: unknown, ctx: Ctx) => (await topOf(ctx, job)).lines,

    columns: async (job: JobParent, _: unknown, ctx: Ctx) => {
      const whole = await full(ctx, job);
      const rows = whole.rows as string[][];
      const mapping = whole.mapping as (string | null)[];
      return (whole.headers as string[]).map((heading, index) => ({
        index,
        letter: columnLetter(index),
        heading,
        field: mapping[index] ?? null,
        samples: rows
          .map((r) => r[index] ?? "")
          .filter(Boolean)
          .slice(0, 3),
      }));
    },

    rowCount: (job: JobParent) => job.total ?? 0,
    excludedCount: (job: JobParent) => job.excluded?.length ?? 0,
    options: (job: JobParent) => {
      if (job.kind !== "MEMBERS") return null;
      const { rolloverConfirmed: _, ...options } = readOptions(job.options);
      return options;
    },
    bookOptions: (job: JobParent) => (job.kind === "BOOKS" ? readBookOptions(job.options) : null),
    ebookOptions: (job: JobParent) => (job.kind === "EBOOKS" ? readEbookOptions(job.options) : null),
    archive: async (job: JobParent) => {
      if (job.kind !== "EBOOKS") return null;
      return {
        name: job.fileName ?? "",
        size: await archiveSize(job.id),
        files: await ebookCount(job.id),
        list: job.listName ?? null,
      };
    },
    hasCredentials: (job: JobParent) =>
      job.credentials !== undefined ? !!job.credentials : !!job.hasCredentialsKnown,
    createdBy: (job: JobParent, _: unknown, ctx: Ctx) =>
      job.createdById ? ctx.prisma.user.findUnique({ where: { id: job.createdById } }) : null,
  },

  ImportPreview: {
    create: ({ plan }: PreviewParent) => plan.counts.CREATE,
    update: ({ plan }: PreviewParent) => plan.counts.UPDATE,
    unchanged: ({ plan }: PreviewParent) => plan.counts.UNCHANGED,
    error: ({ plan }: PreviewParent) => plan.counts.ERROR,
    excluded: ({ plan }: PreviewParent) => plan.counts.EXCLUDED,
    passwordStrength: (parent: PreviewParent) => {
      const strength = parent.kind === "MEMBERS" ? parent.plan.passwordStrength : null;
      return strength && strength !== "OK" ? strength : null;
    },
    passwordExample: (parent: PreviewParent) => {
      if (parent.kind !== "MEMBERS") return null;
      const first = parent.plan.rows.find((r) => r.outcome === "CREATE");
      return first ? makePassword(readOptions(parent.job.options), first.person) : null;
    },
    rolloverCount: (parent: PreviewParent) => (parent.kind === "MEMBERS" ? parent.plan.rollover.count : 0),
    rolloverSample: (parent: PreviewParent) => (parent.kind === "MEMBERS" ? parent.plan.rollover.sample : []),
    rows: (parent: PreviewParent, { outcome, skip, take }: { outcome?: Outcome | null; skip?: number | null; take?: number | null }) => {
      const { job } = parent;
      const from = Math.max(skip ?? 0, 0);
      const to = from + Math.min(Math.max(take ?? 50, 1), 200);
      const cells = job.rows as string[][];
      const where = (index: number) => ({ line: job.lines[index] ?? index + 1, cells: cells[index] ?? [] });
      if (parent.kind === "EBOOKS") {
        return rowsWith(parent.plan.rows, outcome)
          .slice(from, to)
          .map(({ write: _, title, isbn, authors, categories, bookId, file, label, ...r }) => ({
            ...r,
            ...where(r.index),
            memberId: null,
            book: { title, isbn, authors, categories, copies: null, bookId, file, label },
          }));
      }
      if (parent.kind === "BOOKS") {
        return rowsWith(parent.plan.rows, outcome)
          .slice(from, to)
          .map(({ write: _, title, isbn, authors, categories, copies, bookId, ...r }) => ({
            ...r,
            ...where(r.index),
            memberId: null,
            book: { title, isbn, authors, categories, copies, bookId },
          }));
      }
      return rowsWith(parent.plan.rows, outcome)
        .slice(from, to)
        .map((r) => ({ ...r, ...where(r.index), book: null }));
    },
    rowsCount: (parent: PreviewParent, { outcome }: { outcome?: Outcome | null }) =>
      rowsWith<{ outcome: Outcome }>(parent.plan.rows, outcome).length,
    unlistedFiles: (parent: PreviewParent) => (parent.kind === "EBOOKS" ? parent.plan.unlisted.slice(0, 200) : []),
    unlistedCount: (parent: PreviewParent) => (parent.kind === "EBOOKS" ? parent.plan.unlisted.length : 0),
  },
};
