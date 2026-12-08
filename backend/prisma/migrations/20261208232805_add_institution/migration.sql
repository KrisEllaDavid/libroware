-- CreateEnum
CREATE TYPE "InstitutionType" AS ENUM ('UNIVERSITY', 'SCHOOL', 'INSTITUTE', 'OTHER');

-- CreateTable
CREATE TABLE "Institution" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL DEFAULT '',
    "shortName" TEXT NOT NULL DEFAULT '',
    "type" "InstitutionType" NOT NULL DEFAULT 'UNIVERSITY',
    "address" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "website" TEXT,
    "logoUpdatedAt" TIMESTAMP(3),
    "primaryColor" TEXT NOT NULL DEFAULT '#1F7454',
    "accentColor" TEXT NOT NULL DEFAULT '#D97706',
    "defaultLanguage" TEXT NOT NULL DEFAULT 'fr',
    "finesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "fineRatePerDay" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "currency" TEXT NOT NULL DEFAULT 'XAF',
    "reservationHoldHours" INTEGER NOT NULL DEFAULT 48,
    "setupCompletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Institution_pkey" PRIMARY KEY ("id")
);

-- One institution per installation.
ALTER TABLE "Institution" ADD CONSTRAINT "Institution_single_row" CHECK ("id" = 1);

-- The row exists from the start; the setup wizard fills it in. An installation
-- upgraded from a version that already recorded fines keeps them switched on.
INSERT INTO "Institution" ("id", "finesEnabled", "updatedAt")
VALUES (1, EXISTS (SELECT 1 FROM "Fine"), CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
