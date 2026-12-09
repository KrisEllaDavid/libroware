-- E-books (Phase 3): a book's format, its e-book files, and each reader's
-- progress and bookmarks in them.

-- CreateEnum
CREATE TYPE "BookFormat" AS ENUM ('PHYSICAL', 'DIGITAL', 'BOTH');

-- CreateEnum
CREATE TYPE "EbookAccess" AS ENUM ('ONLINE', 'DOWNLOAD');

-- CreateEnum
CREATE TYPE "EbookFormat" AS ENUM ('PDF', 'EPUB');

-- AlterEnum
ALTER TYPE "FileKind" ADD VALUE 'EBOOK';

-- AlterTable
ALTER TABLE "Book" ADD COLUMN     "ebookAccess" "EbookAccess" NOT NULL DEFAULT 'ONLINE',
ADD COLUMN     "format" "BookFormat" NOT NULL DEFAULT 'PHYSICAL',
ADD COLUMN     "watermark" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "EbookFile" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "format" "EbookFormat" NOT NULL,
    "label" TEXT,
    "fileName" TEXT NOT NULL,
    "pageCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EbookFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReadingProgress" (
    "userId" TEXT NOT NULL,
    "ebookFileId" TEXT NOT NULL,
    "position" TEXT NOT NULL,
    "fraction" DOUBLE PRECISION NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReadingProgress_pkey" PRIMARY KEY ("userId","ebookFileId")
);

-- CreateTable
CREATE TABLE "Bookmark" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ebookFileId" TEXT NOT NULL,
    "position" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Bookmark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EbookFile_fileId_key" ON "EbookFile"("fileId");

-- CreateIndex
CREATE INDEX "EbookFile_bookId_idx" ON "EbookFile"("bookId");

-- CreateIndex
CREATE INDEX "ReadingProgress_userId_updatedAt_idx" ON "ReadingProgress"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "Bookmark_userId_ebookFileId_idx" ON "Bookmark"("userId", "ebookFileId");

-- AddForeignKey
ALTER TABLE "EbookFile" ADD CONSTRAINT "EbookFile_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EbookFile" ADD CONSTRAINT "EbookFile_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "StoredFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadingProgress" ADD CONSTRAINT "ReadingProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReadingProgress" ADD CONSTRAINT "ReadingProgress_ebookFileId_fkey" FOREIGN KEY ("ebookFileId") REFERENCES "EbookFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_ebookFileId_fkey" FOREIGN KEY ("ebookFileId") REFERENCES "EbookFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "EbookFile" ADD CONSTRAINT "EbookFile_label_check" CHECK (char_length("label") BETWEEN 1 AND 120);
ALTER TABLE "EbookFile" ADD CONSTRAINT "EbookFile_fileName_check" CHECK (char_length("fileName") BETWEEN 1 AND 255);
ALTER TABLE "EbookFile" ADD CONSTRAINT "EbookFile_pageCount_check" CHECK ("pageCount" > 0);
ALTER TABLE "ReadingProgress" ADD CONSTRAINT "ReadingProgress_fraction_check" CHECK ("fraction" >= 0 AND "fraction" <= 1);
ALTER TABLE "ReadingProgress" ADD CONSTRAINT "ReadingProgress_position_check" CHECK (char_length("position") BETWEEN 1 AND 200);
ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_position_check" CHECK (char_length("position") BETWEEN 1 AND 200);
ALTER TABLE "Bookmark" ADD CONSTRAINT "Bookmark_label_check" CHECK (char_length("label") BETWEEN 1 AND 120);
