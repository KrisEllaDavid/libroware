-- Files stored through a storage driver (Phase 3). Covers, photos and the
-- logo point at a StoredFile row instead of holding a URL. Photos and a logo
-- already on disk are adopted at start-up (services/storage/adopt.ts), which
-- is also why logoUpdatedAt can go: the file itself says whether there is one.

-- CreateEnum
CREATE TYPE "StorageDriver" AS ENUM ('LOCAL', 'CLOUDINARY');

-- CreateEnum
CREATE TYPE "FileKind" AS ENUM ('COVER', 'PHOTO', 'LOGO');

-- AlterTable
ALTER TABLE "Book" ADD COLUMN     "coverFileId" TEXT;

-- AlterTable
ALTER TABLE "Institution" DROP COLUMN "logoUpdatedAt",
ADD COLUMN     "logoFileId" TEXT,
ADD COLUMN     "storageDriver" "StorageDriver" NOT NULL DEFAULT 'LOCAL';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "photoFileId" TEXT;

-- CreateTable
CREATE TABLE "StoredFile" (
    "id" TEXT NOT NULL,
    "kind" "FileKind" NOT NULL,
    "driver" "StorageDriver" NOT NULL,
    "key" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoredFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoredFile_kind_createdAt_idx" ON "StoredFile"("kind", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StoredFile_driver_key_key" ON "StoredFile"("driver", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Book_coverFileId_key" ON "Book"("coverFileId");

-- CreateIndex
CREATE UNIQUE INDEX "Institution_logoFileId_key" ON "Institution"("logoFileId");

-- CreateIndex
CREATE UNIQUE INDEX "User_photoFileId_key" ON "User"("photoFileId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_photoFileId_fkey" FOREIGN KEY ("photoFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Book" ADD CONSTRAINT "Book_coverFileId_fkey" FOREIGN KEY ("coverFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Institution" ADD CONSTRAINT "Institution_logoFileId_fkey" FOREIGN KEY ("logoFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A row describes real bytes.
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_size_check" CHECK ("size" >= 0);
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_key_check" CHECK (char_length("key") BETWEEN 1 AND 300);
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_mime_check" CHECK (char_length("mime") BETWEEN 3 AND 100);
