import { getApiUrl } from "../config/api";

/** As the API enforces it; checked here too so a 400 MB scan fails before it is sent. */
export const MAX_EBOOK_BYTES = 200 * 1024 * 1024;

export interface UploadedEbook {
  id: string;
  format: "PDF" | "EPUB";
  /** PDFs only. */
  pageCount: number | null;
  size: number;
}

/** A refusal the API explained, with its HTTP status. */
export class UploadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * The upload route sits beside the GraphQL endpoint: /api/graphql on the web,
 * a full URL in the desktop app.
 */
function uploadUrl(bookId: string): string {
  return getApiUrl().replace(/graphql\/?$/, `uploads/ebooks/${encodeURIComponent(bookId)}`);
}

/**
 * Sends one PDF or EPUB to a book. XMLHttpRequest rather than fetch, because fetch
 * still reports no progress for a request body, and a 150 MB scan over Wi-Fi
 * needs a bar that moves.
 */
export function uploadEbook(
  bookId: string,
  file: File,
  options: { label?: string; onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<UploadedEbook> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", uploadUrl(bookId));
    const token = localStorage.getItem("token");
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.responseType = "json";

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) options.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      const body = xhr.response as { error?: string } & Partial<UploadedEbook> | null;
      if (xhr.status === 201 && body?.id) return resolve(body as UploadedEbook);
      reject(new UploadError(body?.error || `Upload failed (${xhr.status})`, xhr.status));
    };
    xhr.onerror = () => reject(new UploadError("The connection to the server was lost.", 0));
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    options.signal?.addEventListener("abort", () => xhr.abort(), { once: true });

    const form = new FormData();
    // Fields before the file: the server reads them as the form streams in.
    if (options.label) form.append("label", options.label);
    form.append("file", file, file.name);
    xhr.send(form);
  });
}
