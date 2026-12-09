/**
 * PDF work for e-books: checking an upload, and stamping a reader's copy.
 *
 * pdf-lib holds the whole document in memory, a few times its size while it
 * parses, so these run one at a time: two 200 MB books stamped at once must
 * not take the server's memory with them.
 *
 * The stamp is deterrence with attribution, not DRM (as in esignprep): a
 * copy forwarded to a class group carries the name and ID number of the
 * person who forwarded it.
 */

import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";

let queue: Promise<unknown> = Promise.resolve();

/** Runs heavy PDF work after any already running, one at a time. */
export function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

/** "%PDF-" within the first kilobyte, where the format allows it to start. */
export function looksLikePdf(head: Buffer): boolean {
  return head.subarray(0, 1024).includes("%PDF-");
}

export class PdfRejected extends Error {}

/** Opens the document to check it can be read and stamped, and counts its pages. */
export async function inspectPdf(bytes: Buffer): Promise<{ pageCount: number }> {
  return oneAtATime(async () => {
    let pdf: PDFDocument;
    try {
      pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    } catch (err) {
      // By its message: pdf-lib's errors are ES5 classes, so instanceof fails.
      if (/is encrypted/.test((err as Error).message)) {
        throw new PdfRejected(
          "This PDF is locked with a password or by its publisher, so it cannot be stamped with the reader's name. Upload an unlocked copy.",
        );
      }
      throw new PdfRejected(`This PDF cannot be read (${(err as Error).message}). The file may be damaged.`);
    }
    const pageCount = pdf.getPageCount();
    if (pageCount < 1) throw new PdfRejected("This PDF has no pages.");
    return { pageCount };
  });
}

export interface Stamp {
  /** "Aïcha Nkoulou · 21S0042": across each page, faint. */
  mark: string;
  /** "Université de Test · copy for Aïcha Nkoulou · 21S0042": along the foot of each page. */
  footer: string;
}

/** Helvetica only knows Latin-1-ish characters: drop accents it lacks, then anything else. */
function printable(text: string, known: Set<number>): string {
  return [...text]
    .map((ch) => {
      if (known.has(ch.codePointAt(0) ?? 0)) return ch;
      const bare = ch.normalize("NFD").replace(/\p{M}/gu, "");
      return [...bare].every((c) => known.has(c.codePointAt(0) ?? 0)) ? bare : "?";
    })
    .join("");
}

export async function stampPdf(bytes: Buffer, stamp: Stamp): Promise<Uint8Array> {
  return oneAtATime(async () => {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const known = new Set(font.getCharacterSet());
    const mark = printable(stamp.mark, known);
    const footer = printable(stamp.footer, known);

    for (const page of pdf.getPages()) {
      const { width, height } = page.getSize();
      // Faint enough to read through, dark enough to survive a phone photo
      // of the screen, the leak a screenshot block cannot stop.
      const size = Math.max(16, Math.min(34, width / 18));
      page.drawText(mark, {
        x: width * 0.12,
        y: height * 0.3,
        size,
        font,
        color: rgb(0.25, 0.3, 0.45),
        opacity: 0.1,
        rotate: degrees(38),
      });
      const footerSize = 7.5;
      const footerWidth = font.widthOfTextAtSize(footer, footerSize);
      page.drawText(footer, {
        x: Math.max(8, (width - footerWidth) / 2),
        y: 10,
        size: footerSize,
        font,
        color: rgb(0.42, 0.45, 0.52),
        opacity: 0.8,
      });
    }
    return pdf.save({ useObjectStreams: true });
  });
}
