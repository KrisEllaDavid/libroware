-- Member records: who each person is to the institution, and the details the
-- library keeps about them.

-- CreateEnum
CREATE TYPE "MemberCategory" AS ENUM ('STUDENT', 'TEACHER', 'STAFF', 'VISITOR');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('FEMALE', 'MALE');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "category" "MemberCategory" NOT NULL DEFAULT 'STUDENT',
ADD COLUMN     "department" TEXT,
ADD COLUMN     "fieldOfStudy" TEXT,
ADD COLUMN     "gender" "Gender",
ADD COLUMN     "idNumber" TEXT,
ADD COLUMN     "level" TEXT,
ADD COLUMN     "matricule" TEXT,
ADD COLUMN     "nationality" TEXT,
ADD COLUMN     "organisation" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "position" TEXT;

-- Existing accounts: librarians and administrators are staff; everyone else
-- is taken to be a student until the library says otherwise.
UPDATE "User" SET "category" = 'STAFF' WHERE "role" IN ('LIBRARIAN', 'ADMIN');

-- CreateIndex
CREATE UNIQUE INDEX "User_matricule_key" ON "User"("matricule");

-- CreateIndex
CREATE INDEX "User_category_idx" ON "User"("category");
