/**
 * The Prisma client, extended to write an AuditLog row for every create,
 * update and delete on the audited models, and to note every write for the
 * live updates (services/live.ts).
 *
 * The acting user and the request's set of changes come from `auditContext`,
 * an AsyncLocalStorage that the API routes fill per request, so resolvers
 * never pass them by hand.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaClient } from "@prisma/client";
import { type ChangeSet, noteWrite } from "./services/live.js";

export const auditContext = new AsyncLocalStorage<{ userId: string | null; changes?: ChangeSet }>();

const AUDITED_MODELS = new Set([
  "User", "Book", "Borrow", "Author", "Category", "Fine", "Reservation", "Review", "Institution",
  "LoanRule", "AcademicUnit", "AcademicLevel", "EbookFile",
]);
const AUDITED_OPS: Record<string, string> = {
  create: "CREATE",
  update: "UPDATE",
  delete: "DELETE",
};

/** The unextended client. Audit rows are written through it so they are not audited themselves. */
export const baseClient = new PrismaClient();

export const db = baseClient.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const result = await query(args);
        noteWrite(auditContext.getStore()?.changes, model, operation, args, result);
        const action = AUDITED_OPS[operation];
        if (action && AUDITED_MODELS.has(model)) {
          const recordId =
            (result as { id?: unknown } | null)?.id ??
            JSON.stringify((args as { where?: unknown } | undefined)?.where ?? "");
          baseClient.auditLog
            .create({
              data: {
                model,
                action,
                recordId: String(recordId),
                userId: auditContext.getStore()?.userId ?? null,
              },
            })
            .catch((err: unknown) => {
              console.error("[audit] failed to record", model, action, (err as Error).message);
            });
        }
        return result;
      },
    },
  },
});

export type Db = typeof db;

/** What a resolver can write through: the client itself or an interactive transaction. */
export type DbTx = Omit<Db, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;

export async function disconnectDb(): Promise<void> {
  await baseClient.$disconnect();
}
