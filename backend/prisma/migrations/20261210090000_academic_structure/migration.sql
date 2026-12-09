-- The institution's academic structure: faculties, departments and programmes
-- as a tree, and an ordered list of levels. Members link to them; their free-text
-- fields stay for anything outside the structure.

-- CreateEnum
CREATE TYPE "UnitKind" AS ENUM ('FACULTY', 'DEPARTMENT', 'PROGRAMME');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "levelId" TEXT,
ADD COLUMN     "unitId" TEXT;

-- CreateTable
CREATE TABLE "AcademicUnit" (
    "id" TEXT NOT NULL,
    "kind" "UnitKind" NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "parentId" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicUnit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AcademicUnit_name_check" CHECK (char_length("name") BETWEEN 1 AND 120),
    CONSTRAINT "AcademicUnit_code_check" CHECK ("code" IS NULL OR char_length("code") BETWEEN 1 AND 20)
);

-- CreateTable
CREATE TABLE "AcademicLevel" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicLevel_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AcademicLevel_name_check" CHECK (char_length("name") BETWEEN 1 AND 60)
);

-- CreateIndex
CREATE INDEX "AcademicUnit_parentId_idx" ON "AcademicUnit"("parentId");

-- CreateIndex
CREATE INDEX "User_unitId_idx" ON "User"("unitId");

-- CreateIndex
CREATE INDEX "User_levelId_idx" ON "User"("levelId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "AcademicUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_levelId_fkey" FOREIGN KEY ("levelId") REFERENCES "AcademicLevel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicUnit" ADD CONSTRAINT "AcademicUnit_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "AcademicUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
