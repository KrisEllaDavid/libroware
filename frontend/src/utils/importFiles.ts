import { getApiUrl } from "../config/api";
import type { ImportKind } from "../graphql/imports";
import { UploadError } from "./ebookUpload";

export { UploadError };

/** As the API enforces it. */
export const MAX_LIST_BYTES = 10 * 1024 * 1024;

/** As the API enforces it: a ZIP of e-books. */
export const MAX_ZIP_BYTES = 4 * 1024 * 1024 * 1024;

/** What the file picker offers: spreadsheets and CSV files. */
export const LIST_TYPES =
  ".xlsx,.xls,.ods,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv";

/** For e-books: the ZIP, and its list. */
export const ZIP_TYPES = ".zip,application/zip,application/x-zip-compressed";

export const isZipFile = (file: File) => /\.zip$/i.test(file.name) || /zip/.test(file.type);

/** The import routes sit beside the GraphQL endpoint: /api/imports on the web. */
const importsUrl = (path: string) => getApiUrl().replace(/graphql\/?$/, `imports/${path}`);

const token = () => localStorage.getItem("token");

/**
 * Sends a list (of members, or of books) to be read. Resolves with the new
 * import's id. XMLHttpRequest for the progress bar, as for e-books.
 */
export function uploadList(kind: Exclude<ImportKind, "EBOOKS">, file: File, onProgress?: (fraction: number) => void): Promise<string> {
  const form = new FormData();
  form.append("file", file, file.name);
  return send(kind === "BOOKS" ? "books" : "members", form, 201, onProgress);
}

/**
 * Sends a ZIP of e-books, with its list unless the ZIP holds it (without
 * one, the server makes it from the files, with headings in `lang`).
 */
export function uploadEbooks(
  zip: File,
  list: File | null,
  lang: "en" | "fr",
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const form = new FormData();
  // The fields first: the server reads them before the files arrive.
  form.append("lang", lang);
  if (list) form.append("list", list, list.name);
  form.append("archive", zip, zip.name);
  return send("ebooks", form, 201, onProgress);
}

/** Another list for an e-books import not yet run. */
export function replaceImportList(id: string, file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file, file.name);
  return send(`${encodeURIComponent(id)}/list`, form, 200);
}

/** Whether the server has room for a ZIP of this size; the reason when it has not. */
export async function roomForZip(size: number): Promise<{ enough: boolean; error: string | null }> {
  const bearer = token();
  try {
    const res = await fetch(`${importsUrl("ebooks/room")}?size=${size}`, {
      headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
    });
    if (!res.ok) return { enough: true, error: null };
    return (await res.json()) as { enough: boolean; error: string | null };
  } catch {
    // The upload will say what is wrong.
    return { enough: true, error: null };
  }
}

/** Posts a form to an import route, resolving with the import's id. */
function send(path: string, form: FormData, expected: number, onProgress?: (fraction: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", importsUrl(path));
    const bearer = token();
    if (bearer) xhr.setRequestHeader("Authorization", `Bearer ${bearer}`);
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      const body = xhr.response as { id?: string; error?: string } | null;
      if (xhr.status === expected && body?.id) return resolve(body.id);
      reject(new UploadError(body?.error || `Upload failed (${xhr.status})`, xhr.status));
    };
    xhr.onerror = () => reject(new UploadError("The connection to the server was lost.", 0));
    xhr.send(form);
  });
}

/**
 * Downloads an import's report, its first passwords, or its list as it
 * stands (corrections made), as Excel or CSV, in the given language. Fetched with the session's token, then handed to the
 * browser as a file.
 */
export async function downloadImportFile(
  id: string,
  what: "report" | "credentials" | "list",
  format: "xlsx" | "csv",
  lang: "en" | "fr",
): Promise<void> {
  const bearer = token();
  const res = await fetch(`${importsUrl(`${encodeURIComponent(id)}/${what}`)}?format=${format}&lang=${lang}`, {
    headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const named = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = named || `${what}.${format}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Where members sign in, for their slips: this page's address on the web; the
 * server's in the desktop app, which loads its pages from disk.
 */
export function signInAddress(): string {
  const api = getApiUrl();
  return /^https?:\/\//i.test(api) ? new URL(api).origin : window.location.origin;
}
