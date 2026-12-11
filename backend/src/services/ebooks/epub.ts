/**
 * EPUB work for e-books: checking an upload, and stamping a reader's copy.
 *
 * An EPUB is a ZIP of XHTML chapters described by a package file (the OPF),
 * which META-INF/container.xml points to. The check opens only those small
 * files; stamping unpacks the book, adds the reader's name to each chapter
 * and packs it again. Like PDFs (pdf.ts), stamping runs one book at a time.
 *
 * The stamp is a line at the top and the foot of every chapter: reflowing
 * text has no fixed pages to print a mark across, so a copy passed around
 * carries its reader's name and ID number where anyone reading it sees them.
 */

import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped, type Zippable } from "fflate";
import { oneAtATime, type Stamp } from "./pdf.js";

export const EPUB_MIME = "application/epub+zip";

/** Past this, unpacked, a book is refused: an EPUB's text is a few MB; this is a bomb or a mistake. */
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;
/** The package and container files are small; a huge one is not a book. */
const MAX_XML_BYTES = 8 * 1024 * 1024;

/**
 * Font obfuscation (IDPF and Adobe): fonts scrambled with the book's own
 * identifier so they are not lifted out, which any reader undoes. Anything
 * else listed in META-INF/encryption.xml is a publisher's DRM.
 */
const FONT_OBFUSCATION = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);

/** A ZIP's local file header. Whether it is an EPUB is for inspectEpub to say. */
export function looksLikeZip(head: Buffer): boolean {
  return head.length >= 4 && head.readUInt32LE(0) === 0x04034b50;
}

/** A file that is not an EPUB at all, as opposed to one that is broken or locked. */
export class NotAnEpub extends Error {}
export class EpubRejected extends Error {}

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  removeNSPrefix: true,
  // Entities are left alone: a package file has no business expanding them.
  processEntities: false,
  isArray: (name) => ["rootfile", "item", "itemref", "EncryptedData", "meta"].includes(name),
});

const list = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

interface ManifestItem {
  id: string;
  href: string;
  mediaType: string;
  properties: string;
}

interface Package {
  /** Where the package file is, e.g. "OEBPS/content.opf". */
  opfPath: string;
  /** Spine documents in reading order, as paths inside the ZIP. */
  chapters: { path: string; mediaType: string; fixedLayout: boolean }[];
  /** The package file as written, for its metadata. */
  opfText: string;
}

/** A path inside the book, from an href relative to the package file. */
function resolveHref(opfPath: string, href: string): string {
  let decoded = href.split("#")[0] ?? "";
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Not percent-encoded after all.
  }
  return path.posix.normalize(path.posix.join(path.posix.dirname(opfPath), decoded)).replace(/^(\.\/)+/, "");
}

/** The entry for a path, whatever case or encoding the ZIP stored it under. */
function findEntry(names: string[], wanted: string): string | undefined {
  if (names.includes(wanted)) return wanted;
  const lower = wanted.toLowerCase();
  return names.find((n) => n.toLowerCase() === lower);
}

/**
 * A name as the book's tools meant it. ZIPs written without the UTF-8 flag
 * come back from fflate as Latin-1, but most such tools wrote UTF-8 anyway
 * ("Chapitre_\u00c3\u00a9t\u00c3\u00a9.xhtml" for "Chapitre_\u00e9t\u00e9.xhtml"): decoded again, the name
 * matches the package's hrefs, and is packed back the way it was meant.
 */
function normalName(raw: string): string {
  if (!/[\u0080-\u00ff]/.test(raw) || /[^\u0000-\u00ff]/.test(raw)) return raw;
  const utf8 = Buffer.from(raw, "latin1").toString("utf8");
  return utf8.includes("\uFFFD") ? raw : utf8;
}

/** Unpacked files keyed by their meant names. */
function byName(files: Unzipped): Unzipped {
  const out: Unzipped = {};
  for (const [name, data] of Object.entries(files)) out[normalName(name)] = data;
  return out;
}

function text(bytes: Uint8Array | undefined): string {
  return bytes ? strFromU8(bytes).replace(/^\uFEFF/, "") : "";
}

/**
 * Reads the ZIP's directory, then only the files named: the rest of a 200 MB
 * book stays packed.
 */
function readSome(bytes: Uint8Array, wanted: (name: string) => boolean): { names: string[]; files: Unzipped } {
  const names: string[] = [];
  let unpacked = 0;
  let files: Unzipped;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        const name = normalName(file.name);
        names.push(name);
        unpacked += file.originalSize;
        return wanted(name) && file.originalSize <= MAX_XML_BYTES;
      },
    });
  } catch (err) {
    throw new NotAnEpub(`Not a readable ZIP (${(err as Error).message})`);
  }
  if (unpacked > MAX_UNPACKED_BYTES) {
    throw new EpubRejected("This EPUB is far larger once unpacked than a book can be. The file may be damaged.");
  }
  return { names, files: byName(files) };
}

/** The container, the package, and the DRM check: what both inspecting and stamping need. */
function readPackage(bytes: Uint8Array): Package {
  const meta = (name: string) => /^META-INF\/(container|encryption|rights)\.xml$/i.test(name) || name === "mimetype";
  const first = readSome(bytes, meta);
  const containerName = findEntry(first.names, "META-INF/container.xml");
  const mimetype = text(first.files.mimetype).trim();
  if (!containerName && mimetype !== EPUB_MIME) throw new NotAnEpub("No EPUB container");
  if (!containerName) throw new EpubRejected("This EPUB has no META-INF/container.xml, so its contents cannot be found. The file may be damaged.");

  // Publisher DRM: the chapters are encrypted and only the publisher's app can open them.
  const rightsName = findEntry(first.names, "META-INF/rights.xml");
  const encryptionName = findEntry(first.names, "META-INF/encryption.xml");
  const locked = () =>
    new EpubRejected(
      "This EPUB is locked by its publisher (DRM), so it cannot be read in the app or stamped with the reader's name. Upload a copy without DRM.",
    );
  if (rightsName && first.files[rightsName]?.length) throw locked();
  if (encryptionName) {
    const doc = xml.parse(text(first.files[encryptionName]));
    const methods = list(doc?.encryption?.EncryptedData).map(
      (d: { EncryptionMethod?: { Algorithm?: string } }) => d?.EncryptionMethod?.Algorithm ?? "",
    );
    if (methods.some((m) => !FONT_OBFUSCATION.has(m))) throw locked();
  }

  let opfPath: string | undefined;
  try {
    const container = xml.parse(text(first.files[containerName]));
    const rootfiles = list(container?.container?.rootfiles?.rootfile) as { "full-path"?: string; "media-type"?: string }[];
    opfPath = (rootfiles.find((r) => r["media-type"] === "application/oebps-package+xml") ?? rootfiles[0])?.["full-path"];
  } catch {
    // Reported below.
  }
  if (!opfPath) throw new EpubRejected("This EPUB's container does not say where the book is. The file may be damaged.");
  const opfName = findEntry(first.names, opfPath.replace(/^\/+/, ""));
  if (!opfName) throw new EpubRejected(`This EPUB's package file (${opfPath}) is missing. The file may be damaged.`);

  const second = readSome(bytes, (name) => name === opfName);
  let opf: Record<string, any>;
  try {
    opf = xml.parse(text(second.files[opfName]))?.package;
  } catch (err) {
    throw new EpubRejected(`This EPUB's package file cannot be read (${(err as Error).message}). The file may be damaged.`);
  }
  if (!opf?.manifest || !opf?.spine) throw new EpubRejected("This EPUB's package file has no list of chapters. The file may be damaged.");

  const manifest = new Map<string, ManifestItem>();
  for (const item of list(opf.manifest.item) as Record<string, string>[]) {
    if (item.id && item.href) {
      manifest.set(item.id, { id: item.id, href: item.href, mediaType: item["media-type"] ?? "", properties: item.properties ?? "" });
    }
  }
  const metas = list(opf.metadata?.meta) as Record<string, string>[];
  const fixedBook = metas.some((m) => m.property === "rendition:layout" && String(m["#text"] ?? "").trim() === "pre-paginated");

  const chapters: Package["chapters"] = [];
  for (const ref of list(opf.spine.itemref) as Record<string, string>[]) {
    const item = manifest.get(ref.idref ?? "");
    if (!item) continue;
    const entry = findEntry(second.names, resolveHref(opfName, item.href));
    if (!entry) continue;
    const props = ref.properties ?? "";
    const fixedLayout = props.includes("rendition:layout-pre-paginated") || (fixedBook && !props.includes("rendition:layout-reflowable"));
    chapters.push({ path: entry, mediaType: item.mediaType, fixedLayout });
  }
  if (chapters.length === 0) throw new EpubRejected("This EPUB has no chapters that can be found in the file. The file may be damaged.");
  return { opfPath: opfName, chapters, opfText: text(second.files[opfName]) };
}

/** Opens the book's container and package to check it can be read and stamped, and counts its chapters. */
export async function inspectEpub(bytes: Buffer): Promise<{ chapters: number }> {
  return oneAtATime(async () => ({ chapters: readPackage(bytes).chapters.length }));
}

/** What a book says about itself in its package file, as text. */
export interface EpubDetails {
  title: string;
  /** Its authors (creators whose role is not another one, such as illustrator). */
  authors: string[];
  /** As written: "1958", "2010-05-12T00:00:00Z". */
  date: string;
  /** ISBNs among them, as "urn:isbn:978...", "978-2-07-..." or not at all. */
  identifiers: string[];
  subjects: string[];
  description: string;
}

/** Metadata is read as text: a parsed number would lose an ISBN's leading zero. */
const metadataXml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  removeNSPrefix: true,
  processEntities: false,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => ["title", "creator", "date", "identifier", "subject", "description", "meta"].includes(name),
});

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** An element's text, entities decoded and any markup (descriptions often hold HTML) taken out. */
function plain(value: unknown): string {
  const raw = value && typeof value === "object" ? ((value as Record<string, unknown>)["#text"] ?? "") : (value ?? "");
  const decode = (s: string) =>
    s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, e: string) => {
      if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? whole;
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
  // Twice: an escaped description ("&lt;p&gt;") becomes markup, and that markup's entities text.
  return decode(decode(String(raw)).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** The title, authors, date, identifiers, subjects and description an EPUB gives itself. */
export function epubDetails(bytes: Uint8Array): EpubDetails {
  const { opfText } = readPackage(bytes);
  const metadata = (metadataXml.parse(opfText)?.package?.metadata ?? {}) as Record<string, unknown>;
  const attr = (v: unknown, name: string) => (v && typeof v === "object" ? String((v as Record<string, unknown>)[name] ?? "") : "");
  // EPUB 3 gives roles in <meta refines="#id" property="role">; EPUB 2 in opf:role.
  const roles = new Map<string, string>();
  for (const m of list(metadata.meta)) {
    if (attr(m, "property") === "role" && attr(m, "refines")) roles.set(attr(m, "refines").replace(/^#/, ""), plain(m));
  }
  const authors = list(metadata.creator)
    .filter((c) => (attr(c, "role") || roles.get(attr(c, "id")) || "aut") === "aut")
    .map(plain)
    .filter(Boolean);
  return {
    title: plain(list(metadata.title)[0]),
    authors,
    date: plain(list(metadata.date)[0]),
    identifiers: list(metadata.identifier).map(plain).filter(Boolean),
    subjects: list(metadata.subject).map(plain).filter(Boolean),
    description: plain(list(metadata.description)[0]),
  };
}

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Already compressed: packing them again only costs time. */
const STORED = /\.(jpe?g|png|gif|webp|avif|mp3|m4a|mp4|ogg|webm|woff2?)$/i;

/** Adds the stamp to one chapter, or leaves it as it is if it is not XHTML we can safely edit. */
function stampChapter(source: Uint8Array, line: string, fixedLayout: boolean): Uint8Array {
  // UTF-16 chapters exist, rarely; editing them as UTF-8 would ruin them.
  if ((source[0] === 0xfe && source[1] === 0xff) || (source[0] === 0xff && source[1] === 0xfe)) return source;
  const doc = strFromU8(source);
  if (doc.includes("\uFFFD") || /<\?xml[^>]*encoding=["'](?!utf-?8)/i.test(doc)) return source;
  const open = /<body\b[^>]*>/i.exec(doc);
  const close = doc.toLowerCase().lastIndexOf("</body>");
  if (!open || close < open.index) return source;

  const words = escapeXml(line);
  const base = "font-family:sans-serif;font-style:normal;font-weight:normal;text-indent:0;text-align:center;letter-spacing:0;";
  let head = "";
  let foot: string;
  if (fixedLayout) {
    // A fixed page has no room to add a line to: the stamp sits on its foot.
    foot = `<div class="libroware-copy" style="${base}position:absolute;left:0;right:0;bottom:4px;z-index:2147483647;font-size:10px;line-height:1.2;color:rgba(70,76,90,0.75);pointer-events:none;">${words}</div>`;
  } else {
    const style = `${base}font-size:0.7em;line-height:1.4;color:#8a8f99;`;
    head = `<div class="libroware-copy" style="${style}margin:0 0 1.5em;">${words}</div>`;
    foot = `<div class="libroware-copy" style="${style}margin:2em 0 0;">${words}</div>`;
  }
  const at = open.index + open[0].length;
  return strToU8(doc.slice(0, at) + head + doc.slice(at, close) + foot + doc.slice(close));
}

/**
 * The reader's copy: every chapter opens and ends with the footer line
 * (institution, reader, ID number). The rest of the book is copied as it is,
 * and the result is a valid EPUB: "mimetype" first and uncompressed.
 */
export async function stampEpub(bytes: Buffer, stamp: Stamp): Promise<Uint8Array> {
  return oneAtATime(async () => {
    const pkg = readPackage(bytes);
    const files = byName(unzipSync(bytes));
    const chapters = new Map(pkg.chapters.map((c) => [c.path, c]));

    const out: Zippable = { mimetype: [strToU8(EPUB_MIME), { level: 0 }] };
    for (const [name, data] of Object.entries(files)) {
      if (name === "mimetype" || name.endsWith("/")) continue;
      const chapter = chapters.get(name);
      const body =
        chapter && /x?html/i.test(chapter.mediaType || name) ? stampChapter(data, stamp.footer, chapter.fixedLayout) : data;
      out[name] = [body, { level: STORED.test(name) ? 0 : 6 }];
    }
    return zipSync(out);
  });
}
