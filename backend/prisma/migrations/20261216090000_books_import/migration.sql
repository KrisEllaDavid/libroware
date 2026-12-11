-- The book catalogue can be imported from a spreadsheet, and a book's page
-- count may be unknown: stock lists rarely give one.
ALTER TYPE "ImportKind" ADD VALUE 'BOOKS';
ALTER TABLE "Book" ALTER COLUMN "pageCount" DROP NOT NULL;
