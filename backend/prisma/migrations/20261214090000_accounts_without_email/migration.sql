-- Members may have no email (they sign in with their matricule), accounts
-- can be inactive, and passwords set by the library expire if unused.
ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "User" ADD COLUMN "passwordExpiresAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "inactiveAt" TIMESTAMP(3);
CREATE INDEX "User_inactiveAt_idx" ON "User"("inactiveAt");

ALTER TABLE "Institution" ADD COLUMN "initialPasswordDays" INTEGER NOT NULL DEFAULT 30;
