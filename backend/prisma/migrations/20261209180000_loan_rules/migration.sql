-- Loan rules per member category, and a count of renewals on each loan.

-- AlterTable
ALTER TABLE "Borrow" ADD COLUMN     "renewals" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "LoanRule" (
    "category" "MemberCategory" NOT NULL,
    "loanDays" INTEGER NOT NULL,
    "maxLoans" INTEGER NOT NULL,
    "maxRenewals" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoanRule_pkey" PRIMARY KEY ("category"),
    CONSTRAINT "LoanRule_loanDays_check" CHECK ("loanDays" BETWEEN 1 AND 365),
    CONSTRAINT "LoanRule_maxLoans_check" CHECK ("maxLoans" BETWEEN 0 AND 100),
    CONSTRAINT "LoanRule_maxRenewals_check" CHECK ("maxRenewals" BETWEEN 0 AND 20)
);

-- Starting rules, editable in Settings. Visitors usually read on site; one
-- book out at a time is the default.
INSERT INTO "LoanRule" ("category", "loanDays", "maxLoans", "maxRenewals", "updatedAt") VALUES
  ('STUDENT', 14, 3, 1, CURRENT_TIMESTAMP),
  ('TEACHER', 30, 10, 2, CURRENT_TIMESTAMP),
  ('STAFF', 21, 5, 1, CURRENT_TIMESTAMP),
  ('VISITOR', 7, 1, 0, CURRENT_TIMESTAMP);
