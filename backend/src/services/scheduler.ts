import cron from "node-cron";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { emailEnabled, notifyDueDates } from "./email.js";

export function startScheduler(prisma: Db): void {
  if (!emailEnabled) {
    console.log("[scheduler] SMTP_HOST is not set: email reminders are off (in-app notifications still work).");
    return;
  }
  const schedule = config.notificationCron;
  if (!cron.validate(schedule)) {
    console.error(`[scheduler] invalid NOTIFICATION_CRON "${schedule}": reminder job not started`);
    return;
  }
  cron.schedule(schedule, () => {
    notifyDueDates(prisma).catch((err: unknown) =>
      console.error("[scheduler] reminder job failed:", (err as Error).message),
    );
  });
  console.log(`[scheduler] due-date reminders scheduled (${schedule})`);
}
