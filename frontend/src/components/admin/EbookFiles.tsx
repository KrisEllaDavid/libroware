import React, { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@apollo/client";
import { useTranslation } from "react-i18next";
import { GET_BOOK_EBOOKS } from "../../graphql/queries";
import { REMOVE_EBOOK_FILE, UPDATE_EBOOK_FILE } from "../../graphql/mutations";
import type { BookFormat, EbookFile } from "../../types";
import { MAX_EBOOK_BYTES, uploadEbook } from "../../utils/ebookUpload";
import { formatBytes } from "../settings/StorageCard";
import { Alert, Button, Icon, IconButton, Spinner, cn } from "../ui";

interface Upload {
  key: number;
  name: string;
  file: File;
  label?: string;
  progress: number;
  state: "waiting" | "sending" | "failed";
  error?: string;
}

/** What the server takes. It checks the contents; this only spares a pointless upload. */
const isEbook = (file: File) =>
  ["application/pdf", "application/epub+zip"].includes(file.type) || /\.(pdf|epub)$/i.test(file.name);

/** "Tome_2-final.pdf" → "Tome 2 final": a starting point the librarian can rename. */
const labelFromName = (name: string) =>
  name.replace(/\.(pdf|epub)$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);

/**
 * The files that make up a book's e-book, in the staff book form: what is
 * there, what each is called, and a drop zone to add more.
 *
 * Reads the book's saved format rather than the form's, because the server
 * only takes files for a book that is already saved as an e-book.
 */
const EbookFiles: React.FC<{ bookId: string; formFormat: BookFormat }> = ({ bookId, formFormat }) => {
  const { t, i18n } = useTranslation();
  const { data, loading, refetch } = useQuery<{
    book: { id: string; format: BookFormat; ebooks: EbookFile[] } | null;
  }>(GET_BOOK_EBOOKS, { variables: { id: bookId }, fetchPolicy: "cache-and-network" });

  const [uploads, setUploads] = useState<Upload[]>([]);
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const nextKey = useRef(1);
  const running = useRef(false);
  const abort = useRef<AbortController | null>(null);

  const [updateFile, { loading: savingLabel }] = useMutation(UPDATE_EBOOK_FILE);
  const [removeFile, { loading: removing }] = useMutation(REMOVE_EBOOK_FILE);

  // Leaving the form stops the upload in flight rather than finishing it unseen.
  useEffect(() => () => abort.current?.abort(), []);

  const files = data?.book?.ebooks ?? [];
  const savedFormat = data?.book?.format;

  // One at a time: a librarian dropping six volumes should not open six
  // 200 MB requests against a small server.
  useEffect(() => {
    if (running.current) return;
    const next = uploads.find((u) => u.state === "waiting");
    if (!next) return;
    running.current = true;
    const controller = new AbortController();
    abort.current = controller;
    const patch = (change: Partial<Upload>) =>
      setUploads((all) => all.map((u) => (u.key === next.key ? { ...u, ...change } : u)));
    patch({ state: "sending", progress: 0 });

    uploadEbook(bookId, next.file, {
      label: next.label,
      signal: controller.signal,
      onProgress: (progress) => patch({ progress }),
    })
      .then(() => {
        setUploads((all) => all.filter((u) => u.key !== next.key));
        void refetch();
      })
      .catch((err: Error) => {
        if (err.name === "AbortError") return;
        patch({ state: "failed", error: err.message });
      })
      .finally(() => {
        running.current = false;
        abort.current = null;
        // Wake the effect for the next file in the queue.
        setUploads((all) => [...all]);
      });
  }, [uploads, bookId, refetch]);

  const addFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const picked = Array.from(list);
    // Several files make a book in volumes, and readers pick between them by
    // label; a single file is the whole book and needs none.
    const label = picked.length > 1 || files.length > 0;
    setUploads((all) => [
      ...all,
      ...picked.map((file): Upload => {
        const key = nextKey.current++;
        const base = { key, name: file.name, file, progress: 0, label: label ? labelFromName(file.name) : undefined };
        if (!isEbook(file)) return { ...base, state: "failed", error: t("ebooks.notEbook") };
        if (file.size > MAX_EBOOK_BYTES) {
          return { ...base, state: "failed", error: t("ebooks.tooLarge", { size: formatBytes(MAX_EBOOK_BYTES, i18n.language) }) };
        }
        return { ...base, state: "waiting" };
      }),
    ]);
  };

  const saveLabel = async () => {
    if (!editing) return;
    setActionError(null);
    try {
      await updateFile({
        variables: { id: editing.id, label: editing.label.trim() || null },
        errorPolicy: "none",
      });
      setEditing(null);
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const remove = async (id: string) => {
    setActionError(null);
    try {
      await removeFile({ variables: { id }, errorPolicy: "none" });
      setConfirmRemove(null);
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const busy = uploads.some((u) => u.state === "sending" || u.state === "waiting");

  return (
    <section className="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
          <Icon name="file" size={17} className="text-emerald-600 dark:text-emerald-400" />
          {t("ebooks.filesTitle")}
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
          {t("ebooks.filesHint", { size: formatBytes(MAX_EBOOK_BYTES, i18n.language) })}
        </p>
      </div>

      {loading && !data ? (
        <p className="flex items-center gap-2 text-sm text-gray-500">
          <Spinner size={15} /> {t("common.loading")}
        </p>
      ) : savedFormat === "PHYSICAL" ? (
        <Alert tone="info">
          {formFormat === "PHYSICAL" ? t("ebooks.chooseFormatFirst") : t("ebooks.saveFormatFirst")}
        </Alert>
      ) : (
        <>
          {files.length > 0 && (
            <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
              {files.map((file, index) => (
                <li key={file.id} className="px-3 py-2.5">
                  {editing?.id === file.id ? (
                    <div className="flex items-center gap-2">
                      <input
                        autoFocus
                        className="input h-9 flex-1"
                        value={editing.label}
                        maxLength={120}
                        placeholder={t("ebooks.labelPlaceholder")}
                        aria-label={t("ebooks.label")}
                        onChange={(e) => setEditing({ id: file.id, label: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void saveLabel();
                          }
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setEditing(null);
                          }
                        }}
                      />
                      <Button size="sm" variant="primary" loading={savingLabel} onClick={() => void saveLabel()}>
                        {t("common.save")}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        {t("common.cancel")}
                      </Button>
                    </div>
                  ) : confirmRemove === file.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 flex-1 text-sm text-gray-700 dark:text-gray-200">
                        {t("ebooks.removeConfirm")}
                      </p>
                      <Button size="sm" variant="destructive" loading={removing} onClick={() => void remove(file.id)}>
                        {t("ebooks.remove")}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(null)}>
                        {t("common.cancel")}
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <span
                        className={cn(
                          "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-2xs font-bold",
                          file.format === "EPUB"
                            ? "bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300"
                            : "bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300",
                        )}
                      >
                        {file.format}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-gray-900 dark:text-white">
                          {file.label || (files.length > 1 ? t("ebooks.partN", { n: index + 1 }) : t("ebooks.wholeBook"))}
                        </p>
                        <p className="truncate text-xs text-gray-500 dark:text-gray-400">
                          {[
                            file.fileName,
                            file.pageCount ? t("ebooks.pages", { count: file.pageCount }) : null,
                            file.size != null ? formatBytes(file.size, i18n.language) : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <IconButton
                        icon="edit"
                        size="sm"
                        label={t("ebooks.rename")}
                        onClick={() => {
                          setConfirmRemove(null);
                          setEditing({ id: file.id, label: file.label ?? "" });
                        }}
                      />
                      <IconButton
                        icon="trash"
                        size="sm"
                        tone="danger"
                        label={t("ebooks.remove")}
                        onClick={() => {
                          setEditing(null);
                          setConfirmRemove(file.id);
                        }}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {uploads.length > 0 && (
            <ul className="space-y-2">
              {uploads.map((u) => (
                <li
                  key={u.key}
                  className={cn(
                    "rounded-lg border px-3 py-2.5 text-sm",
                    u.state === "failed"
                      ? "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/30"
                      : "border-gray-200 dark:border-gray-700",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium text-gray-800 dark:text-gray-100">{u.name}</span>
                    <span data-numeric className="shrink-0 text-xs text-gray-500 dark:text-gray-400">
                      {u.state === "waiting"
                        ? t("ebooks.waiting")
                        : u.state === "sending"
                        ? u.progress >= 1
                          ? t("ebooks.checking")
                          : `${Math.round(u.progress * 100)}%`
                        : null}
                    </span>
                    {u.state !== "sending" && (
                      <IconButton
                        icon="close"
                        size="sm"
                        label={t("common.close")}
                        onClick={() => setUploads((all) => all.filter((x) => x.key !== u.key))}
                      />
                    )}
                    {u.state === "sending" && (
                      <IconButton icon="close" size="sm" label={t("common.cancel")} onClick={() => abort.current?.abort()} />
                    )}
                  </div>
                  {u.state === "sending" && (
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                      <div
                        className={cn(
                          "h-full rounded-full bg-emerald-500 transition-[width] duration-200",
                          u.progress >= 1 && "animate-pulse",
                        )}
                        style={{ width: `${Math.max(2, u.progress * 100)}%` }}
                      />
                    </div>
                  )}
                  {u.state === "failed" && (
                    <p className="mt-1 text-xs text-red-700 dark:text-red-300">{u.error}</p>
                  )}
                </li>
              ))}
            </ul>
          )}

          {busy && <p className="text-xs text-amber-700 dark:text-amber-400">{t("ebooks.keepOpen")}</p>}
          {actionError && <Alert tone="danger">{actionError}</Alert>}

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              addFiles(e.dataTransfer.files);
            }}
            className={cn(
              "flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-5 text-center transition-colors",
              dragging
                ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30"
                : "border-gray-200 dark:border-gray-700",
            )}
          >
            <Icon name="upload" size={22} className="text-gray-400" />
            <p className="text-sm text-gray-600 dark:text-gray-300">{t("ebooks.dropHere")}</p>
            <Button size="sm" icon="plus" onClick={() => inputRef.current?.click()}>
              {t("ebooks.chooseFiles")}
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf,application/epub+zip,.epub"
              multiple
              hidden
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
        </>
      )}
    </section>
  );
};

export default EbookFiles;
