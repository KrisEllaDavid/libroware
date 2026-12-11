import { getApiUrl } from "../config/api";
import type { ImportKind } from "../graphql/imports";
import { UploadError } from "./ebookUpload";

export { UploadError };

/** As the API enforces it. */
export const MAX_LIST_BYTES = 10 * 1024 * 1024;

/** What the file picker offers: spreadsheets and CSV files. */
export const LIST_TYPES =
  ".xlsx,.xls,.ods,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv";

/** The import routes sit beside the GraphQL endpoint: /api/imports on the web. */
const importsUrl = (path: string) => getApiUrl().replace(/graphql\/?$/, `imports/${path}`);

const token = () => localStorage.getItem("token");

/**
 * Sends a list (of members, or of books) to be read. Resolves with the new
 * import's id. XMLHttpRequest for the progress bar, as for e-books.
 */
export function uploadList(kind: ImportKind, file: File, onProgress?: (fraction: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", importsUrl(kind === "BOOKS" ? "books" : "members"));
    const bearer = token();
    if (bearer) xhr.setRequestHeader("Authorization", `Bearer ${bearer}`);
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      const body = xhr.response as { id?: string; error?: string } | null;
      if (xhr.status === 201 && body?.id) return resolve(body.id);
      reject(new UploadError(body?.error || `Upload failed (${xhr.status})`, xhr.status));
    };
    xhr.onerror = () => reject(new UploadError("The connection to the server was lost.", 0));
    const form = new FormData();
    form.append("file", file, file.name);
    xhr.send(form);
  });
}

/**
 * Downloads an import's report or its first passwords, as Excel or CSV, in
 * the given language. Fetched with the session's token, then handed to the
 * browser as a file.
 */
export async function downloadImportFile(
  id: string,
  what: "report" | "credentials",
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
