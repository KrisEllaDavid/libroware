/**
 * Running an import in the background, a batch of rows at a time.
 *
 * The run follows the plan the admin checked (members.ts, books.ts), made
 * again at the start so that it sees the records as they are now. After each
 * batch the job's counts, report and any first passwords given are saved, so the admin
 * sees progress, and a run cut short (a restart) carries on from the first
 * row not yet done when started again: rows done are not done twice.
 *
 * One import runs at a time. Its writes are announced to open screens like
 * any background work (services/live.ts), and audited as the admin's.
 */

import { Prisma, type ImportJob } from "@prisma/client";
import { auditContext, type Db } from "../../db.js";
import { getInstitution } from "../institution.js";
import { type BookField, type BookPlanInput, isBookField, type Named, planBooks, readBookOptions } from "./books.js";
import { hashPasswords } from "./hash.js";
import {
  isMemberField,
  makePassword,
  type MemberField,
  type PlanInput,
  planMembers,
  readOptions,
  rolloverWhere,
} from "./members.js";
import { type Credential, openCredentials, sealCredentials } from "./secrets.js";

const BATCH = 25;
const DAY = 86_400_000;

/** What became of one row. */
export type Result = "CREATED" | "UPDATED" | "UNCHANGED" | "EXCLUDED" | "FAILED";

export interface ReportEntry {
  index: number;
  result: Result;
  memberId: string | null;
  /** The member's name, or the book's title. */
  name: string;
  matricule: string | null;
  email: string | null;
  /** For books. */
  bookId?: string | null;
  isbn?: string | null;
  authors?: string | null;
  /** Why a row failed: the first error, as a code, in English, and the value it names. */
  code?: string;
  text?: string;
  value?: string;
}

/** The parts of a stored job the plan needs. */
export function planInput(job: Pick<ImportJob, "rows" | "lines" | "mapping" | "excluded" | "options">): PlanInput {
  const mapping = (job.mapping as unknown[]).map((f) => (isMemberField(f) ? f : null)) as (MemberField | null)[];
  return {
    rows: job.rows as string[][],
    lines: job.lines,
    mapping,
    excluded: job.excluded,
    options: readOptions(job.options),
  };
}

/** The parts of a stored book import the plan needs. */
export function bookPlanInput(job: Pick<ImportJob, "rows" | "lines" | "mapping" | "excluded" | "options">): BookPlanInput {
  const mapping = (job.mapping as unknown[]).map((f) => (isBookField(f) ? f : null)) as (BookField | null)[];
  return {
    rows: job.rows as string[][],
    lines: job.lines,
    mapping,
    excluded: job.excluded,
    options: readBookOptions(job.options),
  };
}

let running: string | null = null;

/** Reserves the one place for a running import. False if another holds it. */
export function claimImport(jobId: string): boolean {
  if (running) return false;
  running = jobId;
  return true;
}

export function releaseImport(jobId: string): void {
  if (running === jobId) running = null;
}

/**
 * Starts a claimed import, without waiting for it. The job must already be
 * marked RUNNING. Its writes are the admin's in the audit log, and background
 * work for the live updates (not the request's, which is over by then).
 */
export function launchImport(db: Db, jobId: string, adminId: string): void {
  auditContext.run({ userId: adminId }, () => {
    setImmediate(() => {
      void runImport(db, jobId).finally(() => releaseImport(jobId));
    });
  });
}

/** A write refused because of a unique field: someone else got there first. */
const conflict = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
/** A guarded update that found nothing to change: the record moved on meanwhile. */
const changed = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025";

async function runImport(db: Db, jobId: string): Promise<void> {
  try {
    const job = await db.importJob.findUniqueOrThrow({ where: { id: jobId } });
    const deactivated = job.kind === "BOOKS" ? await runBooks(db, job) : await runMembers(db, job);
    await db.importJob.update({
      where: { id: jobId },
      data: { status: "DONE", finishedAt: new Date(), deactivated, error: null },
    });
  } catch (err) {
    console.error("[imports] run failed:", err);
    await db.importJob
      .update({
        where: { id: jobId },
        data: {
          status: "FAILED",
          finishedAt: new Date(),
          error: "The import stopped part-way because of an error on the server. Start it again to carry on.",
        },
      })
      .catch(() => {});
  }
}

/**
 * Books: added, or updated (authors and categories added, copies changed).
 * Authors and categories new to the catalogue are added once, with the
 * first book that names them.
 */
async function runBooks(db: Db, job: ImportJob): Promise<number> {
  const plan = await planBooks(db, bookPlanInput(job));
  const report = ((job.report as ReportEntry[] | null) ?? []).slice(0, job.processed);
  const counts = { created: job.created, updated: job.updated, skipped: job.skipped, failed: job.failed };
  const added = { author: new Map<string, string>(), category: new Map<string, string>() };

  /** The id of an author or category, adding it to the catalogue if it is new. */
  const idOf = async (kind: "author" | "category", named: Named): Promise<string> => {
    if (named.id) return named.id;
    const known = added[kind].get(named.key);
    if (known) return known;
    let id: string;
    if (kind === "author") {
      id = (await db.author.create({ data: { name: named.name }, select: { id: true } })).id;
    } else {
      const find = () => db.category.findFirst({ where: { name: { equals: named.name, mode: "insensitive" } }, select: { id: true } });
      try {
        id = ((await find()) ?? (await db.category.create({ data: { name: named.name }, select: { id: true } }))).id;
      } catch (err) {
        // Added by someone else a moment ago.
        if (!conflict(err)) throw err;
        id = (await find())!.id;
      }
    }
    added[kind].set(named.key, id);
    return id;
  };
  const connect = async (kind: "author" | "category", list: Named[]) =>
    list.length ? { connect: await Promise.all(list.map(async (n) => ({ id: await idOf(kind, n) }))) } : undefined;

  for (let start = job.processed; start < plan.rows.length; start += BATCH) {
    const batch = plan.rows.slice(start, start + BATCH);
    for (const row of batch) {
      const entry: ReportEntry = {
        index: row.index,
        result: "UNCHANGED",
        memberId: null,
        bookId: row.bookId,
        name: row.title,
        matricule: null,
        email: null,
        isbn: row.isbn,
        authors: row.authors.join(", ") || null,
      };
      try {
        const write = row.write;
        if (row.outcome === "CREATE" && write) {
          const { title, isbn, publishedAt, ...rest } = write.data;
          const quantity = write.quantity ?? 1;
          const book = await db.book.create({
            data: {
              ...rest,
              title: title!,
              isbn: isbn!,
              publishedAt: publishedAt!,
              format: "PHYSICAL",
              quantity,
              available: quantity,
              authors: await connect("author", write.authors),
              categories: await connect("category", write.categories),
            },
            select: { id: true },
          });
          entry.result = "CREATED";
          entry.bookId = book.id;
          counts.created++;
        } else if (row.outcome === "UPDATE" && write) {
          const delta = write.delta ?? 0;
          await db.book.update({
            // Fewer copies only while enough are on the shelf: loans made since the check stay possible.
            where: { id: row.bookId!, deletedAt: null, ...(delta < 0 ? { available: { gte: -delta } } : {}) },
            data: {
              ...write.data,
              ...(delta ? { quantity: { increment: delta }, available: { increment: delta } } : {}),
              authors: await connect("author", write.authors),
              categories: await connect("category", write.categories),
            },
            select: { id: true },
          });
          entry.result = "UPDATED";
          counts.updated++;
        } else if (row.outcome === "ERROR") {
          const first = row.messages.find((m) => m.severity === "ERROR");
          Object.assign(entry, { result: "FAILED", code: first?.code, text: first?.text, value: first?.value });
          counts.failed++;
        } else {
          entry.result = row.outcome === "EXCLUDED" ? "EXCLUDED" : "UNCHANGED";
          counts.skipped++;
        }
      } catch (err) {
        if (conflict(err)) {
          Object.assign(entry, { result: "FAILED", code: "BOOK_TAKEN_MEANWHILE", text: "A book with this ISBN was added while the import ran." });
        } else if (changed(err)) {
          Object.assign(entry, {
            result: "FAILED",
            code: "BOOK_CHANGED_MEANWHILE",
            text: "The book changed while the import ran (copies lent, or the book deleted): not updated.",
          });
        } else {
          throw err;
        }
        counts.failed++;
      }
      report.push(entry);
    }
    await db.importJob.update({
      where: { id: job.id },
      data: { processed: start + batch.length, ...counts, report: report as unknown as Prisma.InputJsonValue },
    });
  }
  return 0;
}

/** Members: added with a first password, or updated; then the year rollover. Returns the students switched off. */
async function runMembers(db: Db, job: ImportJob): Promise<number> {
  const jobId = job.id;
  const input = planInput(job);
  const plan = await planMembers(db, input);
  const { initialPasswordDays } = await getInstitution(db);
  const expires = () => new Date(Date.now() + initialPasswordDays * DAY);

  const report = ((job.report as ReportEntry[] | null) ?? []).slice(0, job.processed);
  const credentials: Credential[] = (job.credentials && openCredentials(job.credentials)) || [];
  const counts = { created: job.created, updated: job.updated, skipped: job.skipped, failed: job.failed };

  for (let start = job.processed; start < plan.rows.length; start += BATCH) {
    const batch = plan.rows.slice(start, start + BATCH);
    const creating = batch.filter((r) => r.outcome === "CREATE");
    const passwords = creating.map((r) => makePassword(input.options, r.person));
    const hashes = await hashPasswords(passwords);

    for (const row of batch) {
      const entry: ReportEntry = {
        index: row.index,
        result: "UNCHANGED",
        memberId: row.memberId,
        name: `${row.firstName} ${row.lastName}`.trim(),
        matricule: row.matricule,
        email: row.email,
      };
      try {
        if (row.outcome === "CREATE") {
          const i = creating.indexOf(row);
          const user = await db.user.create({
            data: {
              ...(row.data as Prisma.UserUncheckedCreateInput),
              password: hashes[i]!,
              requiresPasswordChange: true,
              passwordExpiresAt: expires(),
            },
          });
          entry.result = "CREATED";
          entry.memberId = user.id;
          credentials.push({ memberId: user.id, index: row.index, password: passwords[i]! });
          counts.created++;
        } else if (row.outcome === "UPDATE") {
          await db.user.update({ where: { id: row.memberId! }, data: row.data as Prisma.UserUncheckedUpdateInput });
          entry.result = "UPDATED";
          counts.updated++;
        } else if (row.outcome === "ERROR") {
          const first = row.messages.find((m) => m.severity === "ERROR");
          Object.assign(entry, { result: "FAILED", code: first?.code, text: first?.text, value: first?.value });
          counts.failed++;
        } else {
          entry.result = row.outcome === "EXCLUDED" ? "EXCLUDED" : "UNCHANGED";
          counts.skipped++;
        }
      } catch (err) {
        if (!conflict(err)) throw err;
        Object.assign(entry, {
          result: "FAILED",
          code: "TAKEN_MEANWHILE",
          text: "Someone with this matricule or email was added while the import ran.",
        });
        counts.failed++;
      }
      report.push(entry);
    }

    await db.importJob.update({
      where: { id: jobId },
      data: {
        processed: start + batch.length,
        ...counts,
        report: report as unknown as Prisma.InputJsonValue,
        credentials: credentials.length ? sealCredentials(credentials) : null,
      },
    });
  }

  let deactivated = 0;
  if (input.options.rollover && input.options.rolloverConfirmed) {
    // Made again: the students added above are in the list too.
    const latest = await planMembers(db, { ...input, options: { ...input.options, rollover: false } });
    ({ count: deactivated } = await db.user.updateMany({
      where: rolloverWhere(latest.rows),
      data: { inactiveAt: new Date() },
    }));
  }

  return deactivated;
}

/**
 * At start-up: an import that was running when the server stopped is marked
 * as stopped, to be started again from where it got to.
 */
export async function recoverImports(db: Db): Promise<void> {
  const { count } = await db.importJob.updateMany({
    where: { status: "RUNNING" },
    data: {
      status: "FAILED",
      error: "The server stopped during the import. Start it again to carry on from where it stopped.",
    },
  });
  if (count) console.log(`[imports] ${count} import(s) were cut short by a restart`);
}

/**
 * First passwords are kept until they have all lapsed (the institution's
 * initialPasswordDays after the import finished), then forgotten.
 */
export function startImportHousekeeping(db: Db): void {
  const tick = async () => {
    const { initialPasswordDays } = await getInstitution(db);
    await db.importJob.updateMany({
      where: { credentials: { not: null }, finishedAt: { lt: new Date(Date.now() - (initialPasswordDays + 1) * DAY) } },
      data: { credentials: null },
    });
  };
  const run = () => void tick().catch((err: unknown) => console.error("[imports] housekeeping failed:", (err as Error).message));
  run();
  setInterval(run, 6 * 3_600_000).unref();
}
