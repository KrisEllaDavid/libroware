/**
 * Due-date reminder emails.
 *
 * Email is optional: on an isolated campus LAN there is often no SMTP server,
 * and then this whole module is a no-op (in-app notifications still work).
 */

import nodemailer, { type Transporter } from "nodemailer";
import type { Prisma } from "@prisma/client";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { getInstitution } from "./institution.js";

const transporter: Transporter | null = config.smtp
  ? nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.port === 465,
      ...(config.smtp.user && { auth: { user: config.smtp.user, pass: config.smtp.pass } }),
    })
  : null;

export const emailEnabled = transporter !== null;

interface Mail {
  /** Members with no email on file get nothing. */
  to: string | null;
  subject: string;
  text: string;
  html: string;
}

export async function sendMail(mail: Mail): Promise<void> {
  if (!transporter || !config.smtp || !mail.to) return;
  try {
    await transporter.sendMail({ from: config.smtp.from, ...mail, to: mail.to });
  } catch (err) {
    console.error(`[email] failed to send to ${mail.to} (${mail.subject}):`, (err as Error).message);
  }
}

/** Names and titles come from imports and user input; never put them in HTML raw. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const borrowInclude = { user: true, book: { include: { authors: true } } } as const;
type BorrowWithDetails = Prisma.BorrowGetPayload<{ include: typeof borrowInclude }>;

/** `{ gte: start of day, lt: start of next day }`, N days from today. */
function dayRange(daysFromNow: number): { gte: Date; lt: Date } {
  const start = new Date();
  start.setDate(start.getDate() + daysFromNow);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { gte: start, lt: end };
}

function bookLine(borrow: BorrowWithDetails): string {
  const authors = borrow.book.authors.map((a) => a.name).join(", ");
  return authors ? `${borrow.book.title} by ${authors}` : borrow.book.title;
}

function fmtDate(date: Date): string {
  return date.toLocaleDateString("en-GB", { year: "numeric", month: "long", day: "numeric" });
}

function reminder(borrow: BorrowWithDetails, subject: string, sentence: string): Mail {
  const name = borrow.user.firstName;
  const book = bookLine(borrow);
  return {
    to: borrow.user.email,
    subject,
    text: `Hi ${name},\n\n"${book}" ${sentence}\n\n— Libroware`,
    html: `<p>Hi ${escapeHtml(name)},</p>\n<p><strong>${escapeHtml(book)}</strong> ${escapeHtml(sentence)}</p>\n<p>— Libroware</p>`,
  };
}

export async function notifyDueDates(prisma: Db): Promise<void> {
  if (!transporter) return;

  // Only mention fees to institutions that charge them.
  const { finesEnabled } = await getInstitution(prisma);
  const avoidFees = finesEnabled ? " to avoid late fees" : "";

  const dueSoon = await prisma.borrow.findMany({
    where: { status: "BORROWED", dueDate: dayRange(3) },
    include: borrowInclude,
  });
  for (const b of dueSoon) {
    await sendMail(
      reminder(
        b,
        `Reminder: "${b.book.title}" is due in 3 days`,
        `is due back on ${fmtDate(b.dueDate)} (in 3 days). Please return it on time${avoidFees}.`,
      ),
    );
  }

  const dueToday = await prisma.borrow.findMany({
    where: { status: "BORROWED", dueDate: dayRange(0) },
    include: borrowInclude,
  });
  for (const b of dueToday) {
    await sendMail(
      reminder(
        b,
        `Reminder: "${b.book.title}" is due today`,
        `is due back today (${fmtDate(b.dueDate)}). Please return it today${avoidFees}.`,
      ),
    );
  }

  // Flip loans that crossed their deadline, then remind everyone who is overdue.
  await prisma.borrow.updateMany({
    where: { status: "BORROWED", dueDate: { lt: new Date() } },
    data: { status: "OVERDUE" },
  });
  const overdue = await prisma.borrow.findMany({ where: { status: "OVERDUE" }, include: borrowInclude });
  for (const b of overdue) {
    const days = Math.max(1, Math.ceil((Date.now() - b.dueDate.getTime()) / (24 * 60 * 60 * 1000)));
    await sendMail(
      reminder(
        b,
        `Overdue notice: "${b.book.title}" (${days}d late)`,
        `was due on ${fmtDate(b.dueDate)} and is now ${days} day(s) overdue. Please return it as soon as possible${finesEnabled ? " — daily late fees are accruing" : ""}.`,
      ),
    );
  }

  console.log(
    `[email] reminders sent: ${dueSoon.length} due in 3 days, ${dueToday.length} due today, ${overdue.length} overdue`,
  );
}
