-- E-books in bulk: a ZIP of PDF and EPUB files with a list that names them.
ALTER TYPE "ImportKind" ADD VALUE 'EBOOKS';

-- The list's name (beside the ZIP, or inside it); null when made from the files.
ALTER TABLE "ImportJob" ADD COLUMN "listName" TEXT;
