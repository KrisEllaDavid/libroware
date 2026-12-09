-- Reading history: when each reader first opened each e-book file.
-- Rows from before this change take their last-read time, the best known.
ALTER TABLE "ReadingProgress" ADD COLUMN "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "ReadingProgress" SET "startedAt" = "updatedAt";

-- Staff list everyone's reading, most recent first.
CREATE INDEX "ReadingProgress_updatedAt_idx" ON "ReadingProgress"("updatedAt");
