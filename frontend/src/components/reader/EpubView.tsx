import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
// Types only: epub.js itself is loaded when a book is opened (see below), so
// it costs nothing to readers who never open an EPUB.
import type { Book, Contents, EpubCFI, Location, NavItem, Rendition } from "epubjs";
import { Spinner } from "../ui";

/** One line of the book's table of contents. */
export interface TocEntry {
  /** A spine document, with its anchor if any: what `display` takes. */
  href: string;
  label: string;
  /** 0 for a top-level entry. */
  depth: number;
}

/** Where the reader is, each time it changes. */
export interface EpubSpot {
  /** The start of what is on screen: what is saved and bookmarked. */
  cfi: string;
  /** The end of what is on screen. */
  endCfi: string;
  /** How far through the book, 0 to 1. Estimated until the book is measured. */
  fraction: number;
  /** The contents entry this page falls under. */
  chapter: string | null;
  /** The spine document on screen. */
  href: string;
  atStart: boolean;
  atEnd: boolean;
}

export interface EpubViewHandle {
  next(): void;
  prev(): void;
  /** A CFI or a contents entry's href. */
  display(target: string): void;
  /** Book order of two CFIs: negative if `a` comes first; NaN until the book is open. */
  compare(a: string, b: string): number;
  /** How far through the book a place is; null until the book is measured. */
  fractionOf(cfi: string): number | null;
}

interface EpubViewProps {
  url: string;
  /** The CFI to open at; the start of the book if null or not found. */
  initialCfi: string | null;
  /** Text size, in percent of the book's own. */
  textSize: number;
  dark: boolean;
  onLoaded: (toc: TocEntry[]) => void;
  /** The book has been measured: `fractionOf` answers from now on. */
  onMeasured: () => void;
  onRelocated: (spot: EpubSpot) => void;
  onError: (message: string) => void;
}

/** Characters per measured location: what a percentage is counted in. */
const LOCATION_CHARS = 1600;
const LOCATIONS_KEY = "libroware:epub-locations:";
/** Measured books kept in this browser; each is a few kB. */
const LOCATIONS_KEPT = 20;
const STYLE_ID = "libroware-reader-style";
/** Past this width, two pages side by side. */
const SPREAD_FROM = 800;

/**
 * The file, fetched whole (epub.js needs all of it to open a ZIP) with the
 * share that has arrived reported as it comes: a 40 MB illustrated book over
 * the library's Wi-Fi takes a while.
 */
async function download(
  url: string,
  signal: AbortSignal,
  onProgress: (fraction: number | null) => void,
): Promise<{ data: ArrayBuffer; tag: string }> {
  const res = await fetch(url, { signal, cache: "no-store" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text.trim().slice(0, 200) || `HTTP ${res.status}`);
  }
  // The ETag names this exact copy (stamped ones differ by reader); without
  // it, the file's address without its token does.
  const tag = res.headers.get("ETag") ?? new URL(url, window.location.href).pathname;
  const total = Number(res.headers.get("Content-Length")) || 0;
  if (!res.body || !total) {
    onProgress(null);
    return { data: await res.arrayBuffer(), tag };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress(Math.min(1, received / total));
  }
  const data = new Uint8Array(received);
  let at = 0;
  for (const chunk of chunks) {
    data.set(chunk, at);
    at += chunk.length;
  }
  return { data: data.buffer, tag };
}

function savedLocations(tag: string): string | null {
  try {
    const raw = localStorage.getItem(LOCATIONS_KEY + tag);
    return raw ? (JSON.parse(raw) as { data: string }).data : null;
  } catch {
    return null;
  }
}

function saveLocations(tag: string, data: string): void {
  try {
    const kept: { key: string; at: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(LOCATIONS_KEY) || key === LOCATIONS_KEY + tag) continue;
      const at = (JSON.parse(localStorage.getItem(key) ?? "{}") as { at?: number }).at ?? 0;
      kept.push({ key, at });
    }
    kept.sort((a, b) => b.at - a.at);
    for (const old of kept.slice(LOCATIONS_KEPT - 1)) localStorage.removeItem(old.key);
    localStorage.setItem(LOCATIONS_KEY + tag, JSON.stringify({ at: Date.now(), data }));
  } catch {
    // Storage full or blocked: the book is measured again next time.
  }
}

interface Look {
  textSize: number;
  dark: boolean;
  /** A fixed-layout book: its pages are designed, so left as they are. */
  fixed: boolean;
}

function css({ textSize, dark, fixed }: Look): string {
  // A designed page keeps its paper, on a dark screen too.
  if (fixed) return ":root { color-scheme: light !important; } html { background: #ffffff; }";
  const rules: string[] = [dark ? "" : ":root { color-scheme: light !important; }"];
  if (textSize !== 100) rules.push(`body { font-size: ${textSize}% !important; }`);
  if (dark) {
    // Books set their own colours, for paper. On a dark page every one of
    // them gives way, except images.
    rules.push(
      ":root { color-scheme: dark !important; }",
      "html, body { background: transparent !important; color: #e5e7eb !important; }",
      "body *:not(img):not(svg):not(video) { color: inherit !important; background-color: transparent !important; border-color: #4b5563 !important; }",
      "a, a * { color: #6ee7b7 !important; }",
    );
  }
  return rules.join("\n");
}

function applyLook(contents: Contents, look: Look): void {
  const doc = contents.document;
  if (!doc) return;
  let style = doc.getElementById(STYLE_ID);
  if (!style) {
    style = doc.createElement("style");
    style.id = STYLE_ID;
    (doc.head ?? doc.documentElement).appendChild(style);
  }
  style.textContent = css(look);
  // A frame whose scheme differs from its page's gets an opaque backdrop
  // (white or black) behind the text: the frame element and the chapter in it
  // say the same, whatever the page around them says.
  const frame = doc.defaultView?.frameElement as HTMLElement | null;
  if (frame) frame.style.colorScheme = look.dark && !look.fixed ? "dark" : "light";
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * An EPUB, laid out in pages to the size of the screen by epub.js: a page is
 * turned with the arrows, the arrow keys, a swipe, or a tap near the edge.
 * Chapters run in sandboxed frames with their scripts off.
 *
 * Percentages need the whole book measured, which runs in the background once
 * it is open and is kept in this browser; until then they are estimated from
 * the chapter the reader is in.
 */
const EpubView = forwardRef<EpubViewHandle, EpubViewProps>(function EpubView(
  { url, initialCfi, textSize, dark, onLoaded, onMeasured, onRelocated, onError },
  ref,
) {
  const { t, i18n } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const [received, setReceived] = useState<number | null>(0);
  const [shown, setShown] = useState(false);

  const book = useRef<Book | null>(null);
  const rendition = useRef<Rendition | null>(null);
  const cfi = useRef<EpubCFI | null>(null);
  const measured = useRef(false);
  const look = useRef<Look>({ textSize, dark, fixed: false });
  const rtl = useRef(false);

  // Callbacks by ref, so a parent re-render does not reopen the book.
  const handlers = useRef({ onLoaded, onMeasured, onRelocated, onError });
  handlers.current = { onLoaded, onMeasured, onRelocated, onError };
  const startAt = useRef(initialCfi);

  /** Forward and back in reading order, whichever way the book runs. */
  const turn = useRef((forward: boolean) => {
    const r = rendition.current;
    if (!r) return;
    void (forward ? r.next() : r.prev());
  });

  // ── Open the book ───────────────────────────────────────────────────────
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let cancelled = false;
    const controller = new AbortController();
    let opened: Book | null = null;

    void (async () => {
      try {
        const [epubjs, file] = await Promise.all([
          import("epubjs"),
          download(url, controller.signal, (fraction) => {
            if (!cancelled) setReceived(fraction);
          }),
        ]);
        if (cancelled) return;
        const ePub = epubjs.default;
        cfi.current = new epubjs.EpubCFI();
        opened = ePub(file.data);
        book.current = opened;
        await opened.ready;
        if (cancelled) return;

        const metadata = opened.packaging.metadata as { layout?: string; direction?: string };
        look.current.fixed = metadata.layout === "pre-paginated";
        rtl.current = metadata.direction === "rtl";

        // The contents, with each entry's href resolved to the spine document
        // it opens: a navigation file in another folder than the package's
        // writes them relative to itself.
        const decoded = (href: string) => {
          try {
            return decodeURI(href);
          } catch {
            return href;
          }
        };
        const sectionHref = (href: string): string | null => {
          const [file, anchor] = href.split("#");
          let section = file ? opened?.spine.get(file) : undefined;
          if (!section && file) {
            const tail = decoded(file).replace(/^(\.\.?\/)+/, "");
            opened?.spine.each((s: { href: string }) => {
              if (!section && tail && decoded(s.href).endsWith(tail)) section = opened?.spine.get(s.href);
            });
          }
          return section ? `${section.href}${anchor ? `#${anchor}` : ""}` : null;
        };
        const toc: TocEntry[] = [];
        const chapterBySection = new Map<number, string>();
        const walk = (items: NavItem[], depth: number) => {
          for (const item of items) {
            const href = sectionHref(item.href);
            const label = item.label.replace(/\s+/g, " ").trim();
            if (href && label) {
              toc.push({ href, label, depth });
              const index = opened?.spine.get(href.split("#")[0])?.index;
              if (index !== undefined && !chapterBySection.has(index)) chapterBySection.set(index, label);
            }
            if (item.subitems?.length) walk(item.subitems, depth + 1);
          }
        };
        walk(opened.navigation?.toc ?? [], 0);
        const sections = Math.max(1, (opened.spine as unknown as { length?: number }).length ?? 1);
        /** The entry a section falls under: its own, or the last one before it. */
        const chapterOf = (index: number) => {
          for (let i = index; i >= 0; i--) {
            const label = chapterBySection.get(i);
            if (label) return label;
          }
          return null;
        };

        const r = opened.renderTo(element, {
          width: "100%",
          height: "100%",
          flow: "paginated",
          spread: "auto",
          minSpreadWidth: SPREAD_FROM,
          allowScriptedContent: false,
        });
        rendition.current = r;
        r.hooks.content.register((contents: Contents) => applyLook(contents, look.current));

        const report = (location: Location) => {
          const start = location?.start;
          if (!start?.cfi) return;
          const exact = measured.current ? opened?.locations.percentageFromCfi(start.cfi) : null;
          const within = start.displayed?.total ? (start.displayed.page - 1) / start.displayed.total : 0;
          const estimate = Math.min(1, (start.index + within) / sections);
          handlers.current.onRelocated({
            cfi: start.cfi,
            endCfi: location.end?.cfi ?? start.cfi,
            fraction: location.atEnd ? 1 : typeof exact === "number" ? exact : estimate,
            chapter: chapterOf(start.index),
            href: start.href,
            atStart: location.atStart,
            atEnd: location.atEnd,
          });
        };
        r.on("relocated", report);

        // Keys and touches inside a chapter happen in its frame, not this page.
        r.on("keydown", (e: KeyboardEvent) => {
          if (e.key === "ArrowRight") turn.current(!rtl.current);
          if (e.key === "ArrowLeft") turn.current(rtl.current);
        });
        let touch: { x: number; y: number; at: number } | null = null;
        r.on("touchstart", (e: TouchEvent) => {
          const p = e.changedTouches[0];
          touch = p ? { x: p.screenX, y: p.screenY, at: Date.now() } : null;
        });
        r.on("touchend", (e: TouchEvent) => {
          const p = e.changedTouches[0];
          const from = touch;
          touch = null;
          if (!p || !from) return;
          const dx = p.screenX - from.x;
          const dy = p.screenY - from.y;
          const quick = Date.now() - from.at < 600;
          if (quick && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
            // Swiping left brings the next page in, as on paper.
            turn.current(dx < 0 !== rtl.current);
            return;
          }
          // A tap near an edge, unless it was on a link or chose some text.
          if (!quick || Math.abs(dx) > 10 || Math.abs(dy) > 10) return;
          const view = (e.target as Node | null)?.ownerDocument?.defaultView;
          if ((e.target as Element | null)?.closest?.("a") || (view?.getSelection()?.toString() ?? "") !== "") return;
          const frame = view?.frameElement?.getBoundingClientRect();
          const bounds = element.getBoundingClientRect();
          if (!frame || bounds.width === 0) return;
          const x = (frame.left + p.clientX - bounds.left) / bounds.width;
          if (x < 0.3) turn.current(rtl.current);
          else if (x > 0.7) turn.current(!rtl.current);
        });

        try {
          await r.display(startAt.current ?? undefined);
        } catch {
          // A place saved in an earlier copy of the file: start at the beginning.
          await r.display();
        }
        if (cancelled) return;
        setShown(true);
        handlers.current.onLoaded(toc);

        // ── Measure the book, for percentages ────────────────────────────
        const known = savedLocations(file.tag);
        if (known) {
          opened.locations.load(known);
        } else {
          await opened.locations.generate(LOCATION_CHARS);
          if (cancelled) return;
          saveLocations(file.tag, opened.locations.save());
        }
        if (cancelled) return;
        measured.current = true;
        handlers.current.onMeasured();
        if (r.location) report(r.location);
      } catch (err) {
        if (!cancelled && (err as { name?: string }).name !== "AbortError") handlers.current.onError(errorText(err));
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      rendition.current = null;
      book.current = null;
      measured.current = false;
      try {
        opened?.destroy();
      } catch {
        // Destroyed mid-load: nothing left to free.
      }
    };
  }, [url]);

  // ── Text size and colours ───────────────────────────────────────────────
  useEffect(() => {
    const previous = look.current;
    look.current = { ...previous, textSize, dark };
    const r = rendition.current;
    if (!r) return;
    for (const contents of r.getContents() as unknown as Contents[]) applyLook(contents, look.current);
    if (previous.textSize !== textSize && !look.current.fixed) {
      // Larger text means more pages: lay the chapter out again, at the same place.
      const at = r.location?.start?.cfi;
      r.clear();
      void r.display(at ?? undefined);
    }
  }, [textSize, dark]);

  // ── The column changing size: the bookmarks panel, a phone turned ───────
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (element.clientWidth > 0 && element.clientHeight > 0) {
          rendition.current?.resize(element.clientWidth, element.clientHeight);
        }
      }, 150);
    });
    observer.observe(element);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  // ← and → on this page (the frame's own keys are handled above).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === "ArrowRight") turn.current(!rtl.current);
      if (e.key === "ArrowLeft") turn.current(rtl.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      next: () => turn.current(true),
      prev: () => turn.current(false),
      display(target: string) {
        void rendition.current?.display(target).catch(() => undefined);
      },
      compare(a: string, b: string) {
        try {
          return cfi.current ? cfi.current.compare(a, b) : Number.NaN;
        } catch {
          return Number.NaN;
        }
      },
      fractionOf(place: string) {
        if (!measured.current || !book.current) return null;
        try {
          const value = book.current.locations.percentageFromCfi(place);
          return typeof value === "number" ? value : null;
        } catch {
          return null;
        }
      },
    }),
    [],
  );

  const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 });

  return (
    <div className="relative h-full w-full bg-white px-3 py-4 dark:bg-gray-900 sm:px-8 sm:py-6">
      <div ref={host} className="mx-auto h-full w-full max-w-6xl" />
      {!shown && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white text-sm text-gray-500 dark:bg-gray-900 dark:text-gray-400">
          <Spinner size={28} className="text-emerald-600" />
          <span data-numeric>
            {received === null || received >= 1
              ? t("ebooks.preparing")
              : t("ebooks.downloadingPercent", { percent: percent.format(received) })}
          </span>
          {received !== null && received < 1 && (
            <div className="h-1.5 w-40 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
              <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-200" style={{ width: `${Math.max(2, received * 100)}%` }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export default EpubView;
