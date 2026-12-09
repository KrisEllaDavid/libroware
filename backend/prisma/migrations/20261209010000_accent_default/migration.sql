-- The accent defaults to the app's own accent (the purple of administrator
-- badges), so an install that never picks colours looks as before.
ALTER TABLE "Institution" ALTER COLUMN "accentColor" SET DEFAULT '#554485';

UPDATE "Institution" SET "accentColor" = '#554485'
WHERE "accentColor" = '#D97706' AND "setupCompletedAt" IS NULL;
