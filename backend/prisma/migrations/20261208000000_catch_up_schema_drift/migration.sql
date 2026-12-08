-- Catch-up migration: schema.prisma gained Fine, Reservation, AuditLog, soft
-- deletes, Borrow.note and Review.userId without a migration being written, so
-- every database built with `prisma migrate deploy` (production included) was
-- missing them.
--
-- Written to be idempotent: a database that was patched by hand (or with
-- `prisma db push`) may already hold some of these objects, and this has to
-- apply cleanly to either state.

-- ── Enum ────────────────────────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "ReservationStatus" AS ENUM ('PENDING', 'FULFILLED', 'CANCELLED', 'EXPIRED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── New columns ─────────────────────────────────────────────────────────────
ALTER TABLE "Book"   ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "User"   ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "Borrow" ADD COLUMN IF NOT EXISTS "note" TEXT;

-- Review.userId: existing reviews only carry the reviewer's email, so link
-- them to the matching user before the column becomes required. A review whose
-- author no longer exists cannot satisfy the new foreign key and is removed.
ALTER TABLE "Review" ADD COLUMN IF NOT EXISTS "userId" TEXT;
UPDATE "Review" r SET "userId" = u."id"
  FROM "User" u
  WHERE r."userId" IS NULL AND lower(u."email") = lower(r."userEmail");
DELETE FROM "Review" WHERE "userId" IS NULL;
ALTER TABLE "Review" ALTER COLUMN "userId" SET NOT NULL;

-- ── New tables ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "Fine" (
    "id" TEXT NOT NULL,
    "borrowId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "dailyRate" DOUBLE PRECISION NOT NULL,
    "daysOverdue" INTEGER NOT NULL,
    "waived" BOOLEAN NOT NULL DEFAULT false,
    "waivedBy" TEXT,
    "waivedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Fine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Reservation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Reservation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AuditLog" (
    "id" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- ── Indexes ─────────────────────────────────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS "Fine_borrowId_key" ON "Fine"("borrowId");
CREATE INDEX IF NOT EXISTS "Fine_userId_idx" ON "Fine"("userId");
CREATE INDEX IF NOT EXISTS "Fine_borrowId_idx" ON "Fine"("borrowId");
CREATE INDEX IF NOT EXISTS "Reservation_userId_idx" ON "Reservation"("userId");
CREATE INDEX IF NOT EXISTS "Reservation_bookId_idx" ON "Reservation"("bookId");
CREATE INDEX IF NOT EXISTS "Reservation_status_idx" ON "Reservation"("status");
CREATE INDEX IF NOT EXISTS "AuditLog_model_recordId_idx" ON "AuditLog"("model", "recordId");
CREATE INDEX IF NOT EXISTS "AuditLog_userId_idx" ON "AuditLog"("userId");
CREATE INDEX IF NOT EXISTS "Book_deletedAt_idx" ON "Book"("deletedAt");
CREATE INDEX IF NOT EXISTS "Borrow_status_idx" ON "Borrow"("status");
CREATE INDEX IF NOT EXISTS "Review_userId_idx" ON "Review"("userId");
CREATE INDEX IF NOT EXISTS "User_role_idx" ON "User"("role");
CREATE INDEX IF NOT EXISTS "User_deletedAt_idx" ON "User"("deletedAt");

-- ── Foreign keys ────────────────────────────────────────────────────────────
-- Review_bookId_fkey is recreated because its delete rule changes to CASCADE.
ALTER TABLE "Review" DROP CONSTRAINT IF EXISTS "Review_bookId_fkey";
ALTER TABLE "Review" ADD CONSTRAINT "Review_bookId_fkey"
  FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$ BEGIN
  ALTER TABLE "Review" ADD CONSTRAINT "Review_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Fine" ADD CONSTRAINT "Fine_borrowId_fkey"
    FOREIGN KEY ("borrowId") REFERENCES "Borrow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Fine" ADD CONSTRAINT "Fine_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_bookId_fkey"
    FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
