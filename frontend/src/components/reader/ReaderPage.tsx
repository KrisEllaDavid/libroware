import React, { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@apollo/client";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { GET_EBOOK_FILE } from "../../graphql/queries";
import { ADD_BOOKMARK, OPEN_EBOOK, REMOVE_BOOKMARK, SAVE_READING_PROGRESS } from "../../graphql/mutations";
import type { Book, Bookmark, EbookFile } from "../../types";
import { assetUrl } from "../../config/api";
import { useToast } from "../../context/ToastContext";
import PdfView, { PdfViewHandle } from "./PdfView";
import { Button, ErrorState, Icon, IconButton, Spinner, cn } from "../ui";

type Entry = EbookFile & {
  book: Pick<Book, "id" | "title" | "coverImage" | "format" | "ebookAccess" | "watermark" | "authors"> & {
    ebooks: Pick<EbookFile, "id" | "label" | "pageCount">[];
  };
};

const ZOOM_STEP = 0.1;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
/** Saving on every page turn would be a request per flick. */
const SAVE_AFTER_MS = 1500;

/** What a file is called to readers: its label, or its place among the book's files. */
export function partName(t: TFunction, label: string | null | undefined, index: number, count: number): string {
  if (label) return label;
  return count > 1 ? t("ebooks.partN", { n: index + 1 }) : t("ebooks.wholeBook");
}

/** /read/:id. Keyed on the id, so moving to another volume starts afresh. */
const ReaderPage: React.FC = () => {
  const { id = "" } = useParams();
  return <Reader key={id} id={id} />;
};

const Reader: React.FC<{ id: string }> = ({ id }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const view = useRef<PdfViewHandle>(null);

  const { data, loading, error, refetch } = useQuery<{ ebookFile: Entry | null }>(GET_EBOOK_FILE, {
    variables: { id },
    fetchPolicy: "network-only",
  });
  const entry = data?.ebookFile ?? null;

  const [openEbook] = useMutation(OPEN_EBOOK);
  const [saveProgress] = useMutation(SAVE_READING_PROGRESS);
  const [addBookmark, { loading: adding }] = useMutation(ADD_BOOKMARK);
  const [removeBookmark] = useMutation(REMOVE_BOOKMARK);

  const [link, setLink] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** Bumped to reopen the book with a fresh link, at the page the reader was on. */
  const [attempt, setAttempt] = useState(0);
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(0);
  const [pageInput, setPageInput] = useState("");
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [panel, setPanel] = useState(false);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [bookmarkLabel, setBookmarkLabel] = useState("");
  const [downloading, setDownloading] = useState(false);

  // ── The link that streams the file to this reader ───────────────────────
  useEffect(() => {
    let live = true;
    setLink(null);
    setFailure(null);
    openEbook({ variables: { id }, errorPolicy: "none" })
      .then((result) => {
        if (live) setLink(assetUrl(result.data.openEbook.url));
      })
      .catch((err: Error) => {
        if (live) setFailure(err.message);
      });
    return () => {
      live = false;
    };
  }, [id, attempt, openEbook]);

  useEffect(() => {
    if (entry) setBookmarks(entry.myBookmarks ?? []);
  }, [entry]);

  // ── Where to open: the saved page first, then wherever the reader got to ─
  const savedPage = Number.parseInt(entry?.myProgress?.position ?? "", 10);
  const openAt = useRef<number | null>(null);
  if (openAt.current === null && entry) openAt.current = Number.isFinite(savedPage) && savedPage > 0 ? savedPage : 1;

  // ── Progress: saved a moment after the reader settles on a page ─────────
  const saved = useRef<string | null>(entry?.myProgress?.position ?? null);
  const pending = useRef<{ page: number; pages: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const next = pending.current;
    pending.current = null;
    if (!next || String(next.page) === saved.current) return;
    saved.current = String(next.page);
    void saveProgress({
      variables: { ebookFileId: id, position: String(next.page), fraction: Math.min(1, next.page / next.pages) },
    }).catch(() => {
      // Offline or signed out: the next page turn tries again.
      saved.current = null;
    });
  }, [id, saveProgress]);

  useEffect(() => {
    if (saved.current === null && entry?.myProgress) saved.current = entry.myProgress.position;
  }, [entry]);

  const onPage = useCallback(
    (current: number) => {
      setPage(current);
      openAt.current = current;
      if (!pages) return;
      pending.current = { page: current, pages };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, SAVE_AFTER_MS);
    },
    [pages, flush],
  );

  // Closing the tab or switching away saves at once.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, [flush]);

  useEffect(() => {
    if (document.activeElement?.id !== "reader-page") setPageInput(page ? String(page) : "");
  }, [page]);

  // ← and → turn pages, unless the reader is typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === "ArrowRight") view.current?.goTo(page + 1);
      if (e.key === "ArrowLeft") view.current?.goTo(page - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [page]);

  const onLoaded = useCallback((count: number) => setPages(count), []);
  const onError = useCallback((message: string) => setFailure(message), []);

  const reopen = () => {
    void refetch();
    setAttempt((n) => n + 1);
  };

  const goTo = (value: string) => {
    const n = Number.parseInt(value, 10);
    if (Number.isFinite(n)) view.current?.goTo(Math.min(Math.max(1, n), pages || 1));
    else setPageInput(String(page));
  };

  const download = async () => {
    setDownloading(true);
    try {
      const result = await openEbook({ variables: { id, download: true }, errorPolicy: "none" });
      // An attachment: the browser saves it and the page stays where it is.
      const a = document.createElement("a");
      a.href = assetUrl(result.data.openEbook.url);
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      addToast((err as Error).message, "error");
    } finally {
      setDownloading(false);
    }
  };

  const markPage = async () => {
    if (!page) return;
    try {
      const result = await addBookmark({
        variables: {
          ebookFileId: id,
          position: String(page),
          label: bookmarkLabel.trim() || t("ebooks.pageN", { page }),
        },
        errorPolicy: "none",
      });
      const created: Bookmark = result.data.addBookmark;
      setBookmarks((all) => [...all, created].sort((a, b) => Number(a.position) - Number(b.position)));
      setBookmarkLabel("");
    } catch (err) {
      addToast((err as Error).message, "error");
    }
  };

  const unmark = async (bookmark: Bookmark) => {
    setBookmarks((all) => all.filter((b) => b.id !== bookmark.id));
    try {
      await removeBookmark({ variables: { id: bookmark.id }, errorPolicy: "none" });
    } catch (err) {
      setBookmarks((all) => [...all, bookmark].sort((a, b) => Number(a.position) - Number(b.position)));
      addToast((err as Error).message, "error");
    }
  };

  // ── Not readable, or not there ──────────────────────────────────────────
  if (error || (!loading && !entry)) {
    return (
      <div className="app-shell page">
        <ErrorState
          title={t("ebooks.openFailed")}
          message={error?.message ?? t("ebooks.notFound")}
          onRetry={error ? () => reopen() : undefined}
        />
        <div className="mt-4 flex justify-center">
          <Button icon="arrowLeft" onClick={() => navigate("/books")}>
            {t("ebooks.backToCatalogue")}
          </Button>
        </div>
      </div>
    );
  }

  const book = entry?.book;
  const files = book?.ebooks ?? [];
  const onThisPage = bookmarks.some((b) => Number(b.position) === page);

  return (
    // Fixed below the 4rem nav, so the page itself never scrolls: only the
    // book does, and its scrollbar is the reader's.
    <div className="fixed inset-x-0 bottom-0 top-16 z-10 flex flex-col bg-white dark:bg-gray-900">
      {/* ── Title ─────────────────────────────────────────────────────── */}
      <header className="flex items-center gap-2 border-b border-gray-200 px-2 py-2 dark:border-gray-800 sm:gap-3 sm:px-4">
        <IconButton
          icon="arrowLeft"
          label={t("ebooks.back")}
          onClick={() => (window.history.length > 1 ? navigate(-1) : navigate("/books"))}
        />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold text-gray-900 dark:text-white sm:text-base">
            {book?.title ?? <span className="text-gray-400">{t("common.loading")}</span>}
          </h1>
          <p className="truncate text-xs text-gray-500 dark:text-gray-400">
            {[
              book?.authors.map((a) => a.name).join(", "),
              book?.watermark ? t("ebooks.personalCopy") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {files.length > 1 && (
          <select
            aria-label={t("ebooks.part")}
            value={id}
            onChange={(e) => navigate(`/read/${e.target.value}`, { replace: true })}
            className="input h-9 w-auto max-w-[7.5rem] py-0 text-sm sm:max-w-[14rem]"
          >
            {files.map((f, i) => (
              <option key={f.id} value={f.id}>
                {partName(t, f.label, i, files.length)}
              </option>
            ))}
          </select>
        )}
        {book?.ebookAccess === "DOWNLOAD" && (
          <Button
            size="sm"
            icon="download"
            loading={downloading}
            onClick={() => void download()}
            aria-label={t("ebooks.download")}
            className="shrink-0"
          >
            <span className="hidden sm:inline">{t("ebooks.download")}</span>
          </Button>
        )}
      </header>

      {/* ── The book, and the bookmarks beside it ─────────────────────── */}
      <div className="relative flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">
          {failure ? (
            <div className="flex h-full items-center justify-center p-6">
              <ErrorState title={t("ebooks.openFailed")} message={failure} onRetry={reopen} />
            </div>
          ) : !link || !entry ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-gray-500 dark:text-gray-400">
              <Spinner size={28} className="text-emerald-600" />
              {t("ebooks.opening")}
            </div>
          ) : (
            <PdfView
              key={`${link}-${attempt}`}
              ref={view}
              url={link}
              initialPage={openAt.current ?? 1}
              zoom={zoom}
              rotation={rotation}
              onLoaded={onLoaded}
              onPage={onPage}
              onError={onError}
            />
          )}
        </div>

        {panel && (
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={() => setPanel(false)}
            className="absolute inset-0 z-10 bg-gray-900/30 lg:hidden"
          />
        )}
        <aside
          aria-label={t("ebooks.bookmarks")}
          className={cn(
            "absolute inset-y-0 right-0 z-20 flex w-[min(20rem,85vw)] flex-col border-l border-gray-200 bg-white shadow-xl transition-transform duration-200 dark:border-gray-800 dark:bg-gray-900",
            "lg:static lg:z-auto lg:shadow-none",
            panel ? "translate-x-0" : "translate-x-full lg:hidden",
          )}
        >
          <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3 dark:border-gray-800">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{t("ebooks.bookmarks")}</h2>
            <IconButton icon="close" size="sm" label={t("common.close")} onClick={() => setPanel(false)} />
          </div>
          <div className="space-y-2 border-b border-gray-200 p-4 dark:border-gray-800">
            <input
              className="input h-9 text-sm"
              value={bookmarkLabel}
              maxLength={120}
              placeholder={page ? t("ebooks.pageN", { page }) : ""}
              aria-label={t("ebooks.bookmarkName")}
              onChange={(e) => setBookmarkLabel(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void markPage()}
            />
            <Button size="sm" variant="primary" icon="bookmark" block loading={adding} disabled={!page} onClick={() => void markPage()}>
              {t("ebooks.addBookmark", { page })}
            </Button>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
            {bookmarks.length === 0 ? (
              <li className="px-2 py-6 text-center text-sm text-gray-500 dark:text-gray-400">{t("ebooks.noBookmarks")}</li>
            ) : (
              bookmarks.map((b) => (
                <li key={b.id} className="group flex items-center gap-1 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800">
                  <button
                    type="button"
                    onClick={() => {
                      view.current?.goTo(Number(b.position));
                      if (window.matchMedia("(max-width: 1023px)").matches) setPanel(false);
                    }}
                    className="min-w-0 flex-1 px-2 py-2 text-left"
                  >
                    <span className="block truncate text-sm font-medium text-gray-800 dark:text-gray-100">{b.label}</span>
                    <span data-numeric className="block text-xs text-gray-500 dark:text-gray-400">
                      {t("ebooks.pageN", { page: b.position })}
                    </span>
                  </button>
                  <IconButton icon="trash" size="sm" tone="danger" label={t("ebooks.removeBookmark")} onClick={() => void unmark(b)} />
                </li>
              ))
            )}
          </ul>
        </aside>
      </div>

      {/* ── Controls ──────────────────────────────────────────────────── */}
      <footer className="flex items-center justify-between gap-2 border-t border-gray-200 px-2 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-gray-800 sm:px-4">
        <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
          <IconButton
            icon="chevronLeft"
            size="sm"
            label={t("ebooks.previousPage")}
            disabled={page <= 1}
            onClick={() => view.current?.goTo(page - 1)}
          />
          <input
            id="reader-page"
            inputMode="numeric"
            aria-label={t("ebooks.goToPage")}
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                goTo(pageInput);
                (e.target as HTMLInputElement).blur();
              }
            }}
            onBlur={() => setPageInput(page ? String(page) : "")}
            className="input h-8 w-12 px-1 text-center text-xs"
            data-numeric
          />
          <span data-numeric className="whitespace-nowrap">
            / {pages || "—"}
          </span>
          <IconButton
            icon="chevronRight"
            size="sm"
            label={t("ebooks.nextPage")}
            disabled={!pages || page >= pages}
            onClick={() => view.current?.goTo(page + 1)}
          />
        </div>

        <div className="flex items-center gap-0.5 sm:gap-1">
          <IconButton
            icon="minus"
            size="sm"
            label={t("ebooks.zoomOut")}
            disabled={zoom <= ZOOM_MIN}
            onClick={() => setZoom((z) => Math.max(ZOOM_MIN, Math.round((z - ZOOM_STEP) * 10) / 10))}
          />
          <button
            type="button"
            onClick={() => setZoom(1)}
            title={t("ebooks.fitWidth")}
            data-numeric
            className={cn(
              "w-11 rounded-md py-1 text-center text-xs font-semibold",
              zoom === 1 ? "text-gray-500 dark:text-gray-400" : "text-emerald-700 dark:text-emerald-400",
            )}
          >
            {Math.round(zoom * 100)}%
          </button>
          <IconButton
            icon="plus"
            size="sm"
            label={t("ebooks.zoomIn")}
            disabled={zoom >= ZOOM_MAX}
            onClick={() => setZoom((z) => Math.min(ZOOM_MAX, Math.round((z + ZOOM_STEP) * 10) / 10))}
          />
          <IconButton icon="rotate" size="sm" label={t("ebooks.rotate")} onClick={() => setRotation((r) => (r + 90) % 360)} />
          <span className="mx-0.5 h-5 w-px bg-gray-200 dark:bg-gray-700" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setPanel((p) => !p)}
            aria-pressed={panel}
            aria-label={t("ebooks.bookmarks")}
            title={t("ebooks.bookmarks")}
            className={cn(
              "relative inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors",
              panel || onThisPage
                ? "text-emerald-700 dark:text-emerald-400"
                : "text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white",
            )}
          >
            <Icon name="bookmark" size={17} fill={onThisPage ? "currentColor" : "none"} />
            {bookmarks.length > 0 && (
              <span data-numeric className="absolute -right-0.5 -top-0.5 min-w-[1rem] rounded-full bg-emerald-600 px-1 text-[0.625rem] font-semibold leading-4 text-white">
                {bookmarks.length}
              </span>
            )}
          </button>
        </div>
      </footer>
    </div>
  );
};

export default ReaderPage;
