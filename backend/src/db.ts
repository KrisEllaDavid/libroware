/**
 * The Prisma client, extended to write an AuditLog row for every create,
 * update and delete on the audited models.
 *
 * The acting user comes from `auditContext`, an AsyncLocalStorage that the
 * GraphQL route fills per request, so resolvers never pass it by hand.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaClient } from "@prisma/client";

export const auditContext = new AsyncLocalStorage<{ userId: string | null }>();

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
