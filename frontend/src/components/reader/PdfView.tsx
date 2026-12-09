import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
// The legacy build: the modern one calls Map.prototype.getOrInsertComputed,
// which WebKit lacks, and every page came out blank on iPhones. The legacy
// bundle is the same renderer with the polyfills compiled in.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
// Bundled as a worker rather than fetched by URL: a content-hashed chunk
// served as .js, which nginx knows how to type and no cache can keep stale.
import PdfWorker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker";
import { Spinner } from "../ui";

/**
 * Pages either side of the visible ones that hold a canvas. iOS Safari has a
 * budget for canvas memory across the whole document and silently stops
 * painting past it, so only a handful exist at once; every other page is an
 * empty box keeping its place in the scroll.
 */
const OVERSCAN = 1;
/** Backing-store pixels one page may use. Past it, density drops, not the page. */
const MAX_CANVAS_AREA = 4_000_000;
/** Between pages, in CSS pixels. */
const GAP = 12;
/**
 * The widest a page is fitted to, in CSS pixels. Past this, on a desktop
 * monitor, a fitted A5 page is a wall of 20-point text; the reader can still
 * zoom in.
 */
const MAX_FIT_WIDTH = 820;
/** Bytes per range request. pdf.js asks for the pieces a page needs, not the file. */
const CHUNK = 256 * 1024;

interface PageBox {
  width: number;
  height: number;
}

export interface PdfViewHandle {
  /** Scrolls to a page, counted from 1. */
  goTo(page: number): void;
}

interface PdfViewProps {
  url: string;
  /** Where to open, counted from 1. */
  initialPage: number;
  /** 1 fits the page to the column. */
  zoom: number;
  /** The reader's extra turn: 0, 90, 180 or 270. */
  rotation: number;
  onLoaded: (pages: number) => void;
  /** The page the reader is on, counted from 1. */
  onPage: (page: number) => void;
  onError: (message: string) => void;
}

/** One page, drawn while near the viewport and dropped when not. */
function PageCanvas({
  doc,
  index,
  scale,
  rotation,
  box,
  onMeasured,
  onError,
}: {
  doc: PDFDocumentProxy;
  index: number;
  scale: number;
  rotation: number;
  /** Already turned: what the page occupies on screen at scale 1. */
  box: PageBox;
  /** The page's real size, at its own rotation, once it is known. */
  onMeasured: (index: number, box: PageBox) => void;
  onError: (message: string) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    let cancelled = false;

    void (async () => {
      let page;
      try {
        page = await doc.getPage(index + 1);
      } catch (err) {
        // Fetching the page's bytes failed: the link lapsed or the server went away.
        if (!cancelled) onError(err instanceof Error ? err.message : String(err));
        return;
      }
      if (cancelled) return;
      const own = page.getViewport({ scale: 1 });
      onMeasured(index, { width: own.width, height: own.height });

      // Added to the page's own rotation: a scan stored sideways and corrected
      // in the file stays corrected.
      const viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
      // At most 2x, then capped by area, which is what Safari enforces.
      const wanted = Math.min(window.devicePixelRatio || 1, 2);
      const area = viewport.width * viewport.height;
      const dpr = area * wanted * wanted > MAX_CANVAS_AREA ? Math.max(1, Math.sqrt(MAX_CANVAS_AREA / area)) : wanted;

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) return;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      task = page.render({
        canvas,
        canvasContext: ctx,
        viewport,
        transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
      });
      try {
        await task.promise;
      } catch (err) {
        // Cancelling is what scrolling past a page does.
        if ((err as { name?: string }).name !== "RenderingCancelledException") {
          console.warn(`[reader] page ${index + 1} did not render`, err);
        }
      }
    })();

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, index, scale, rotation, onMeasured, onError]);

  return (
    <canvas
      ref={ref}
      onContextMenu={(e) => e.preventDefault()}
      style={{ width: box.width * scale, height: box.height * scale }}
      className="block bg-white"
    />
  );
}

/**
 * A PDF in one continuous scroll, drawn with pdf.js rather than handed to the
 * browser: Android has no inline PDF viewer, and the desktop one brings its
 * own download and print buttons, which would undo an online-only policy.
 *
 * It loads by range request. Opening a 300-page scan fetches the pieces the
 * first pages need, not the whole file, and page sizes are learnt as pages
 * are drawn: until then each is assumed to be the size of the first.
 */
const PdfView = forwardRef<PdfViewHandle, PdfViewProps>(function PdfView(
  { url, initialPage, zoom, rotation, onLoaded, onPage, onError },
  ref,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [firstBox, setFirstBox] = useState<PageBox | null>(null);
  const [measured, setMeasured] = useState<Record<number, PageBox>>({});
  const [scale, setScale] = useState(0);
  const [range, setRange] = useState({ first: 0, last: 1 });

  // Callbacks by ref, so a parent re-render does not reopen the document.
  const handlers = useRef({ onLoaded, onPage, onError });
  handlers.current = { onLoaded, onPage, onError };

  /**
   * The page the reader is looking at and how far down it, as a fraction.
   * Every change of layout (zoom, turn, resize, a page found to be another
   * size) puts this point back at the top of the view, so the text under the
   * reader's eyes stays there.
   */
  const anchor = useRef({ page: Math.max(0, initialPage - 1), within: 0 });
  const lastReported = useRef(0);

  // ── Open the document ───────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    // A worker per document: a shared one is destroyed with the first task.
    const worker = pdfjs.PDFWorker.create({ port: new PdfWorker(), verbosity: pdfjs.VerbosityLevel.ERRORS });
    const task: PDFDocumentLoadingTask = pdfjs.getDocument({
      url,
      worker,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
      rangeChunkSize: CHUNK,
      // Only what the pages on screen need: no reading ahead through the whole
      // file, and no full download running beside the range requests.
      disableAutoFetch: true,
      disableStream: true,
    });

    task.promise
      .then(async (opened) => {
        const first = (await opened.getPage(1)).getViewport({ scale: 1 });
        if (cancelled) return;
        anchor.current.page = Math.min(anchor.current.page, opened.numPages - 1);
        setFirstBox({ width: first.width, height: first.height });
        setDoc(opened);
        handlers.current.onLoaded(opened.numPages);
      })
      .catch((err: unknown) => {
        if (!cancelled) handlers.current.onError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
      setDoc(null);
      // The task, then its worker: destroying the worker under a task in
      // flight is what breaks the next document.
      void task
        .destroy()
        .catch(() => undefined)
        .finally(() => worker.destroy());
    };
  }, [url]);

  const pageBoxes = useMemo<PageBox[]>(() => {
    if (!doc || !firstBox) return [];
    return Array.from({ length: doc.numPages }, (_, i) => measured[i] ?? firstBox);
  }, [doc, firstBox, measured]);

  // A quarter turn swaps width and height; everything below reads these.
  const boxes = useMemo(
    () => (rotation % 180 === 0 ? pageBoxes : pageBoxes.map((b) => ({ width: b.height, height: b.width }))),
    [pageBoxes, rotation],
  );

  const onMeasured = useCallback((index: number, box: PageBox) => {
    setMeasured((all) => {
      const known = all[index];
      if (known && Math.abs(known.width - box.width) < 0.5 && Math.abs(known.height - box.height) < 0.5) return all;
      return { ...all, [index]: box };
    });
  }, []);
  const onPageError = useCallback((message: string) => handlers.current.onError(message), []);

  // ── Fit the first page to the column, then apply the zoom ───────────────
  const firstWidth = boxes.length ? boxes[0].width : 0;
  const fit = useCallback(() => {
    const holder = scrollRef.current;
    if (!holder || !firstWidth) return;
    const room = Math.min(MAX_FIT_WIDTH, Math.max(240, holder.clientWidth - (holder.clientWidth < 640 ? 16 : 48)));
    setScale((room / firstWidth) * zoom);
  }, [firstWidth, zoom]);

  useEffect(() => {
    fit();
  }, [fit]);

  useEffect(() => {
    const holder = scrollRef.current;
    if (!holder) return;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fit, 120);
    });
    observer.observe(holder);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [fit]);

  /**
   * Each page on screen, and the scale it is drawn at: the column's, shrunk
   * for a page wider than the first (a fold-out map in a portrait book), so
   * that one still fits the column too.
   */
  const sizes = useMemo(
    () =>
      boxes.map((b) => {
        const s = scale * Math.min(1, firstWidth / b.width);
        return { s, w: b.width * s, h: b.height * s };
      }),
    [boxes, scale, firstWidth],
  );

  // Where each page starts, so finding the visible ones is arithmetic.
  const offsets = useMemo(() => {
    const out: number[] = [];
    let y = GAP;
    for (const size of sizes) {
      out.push(y);
      y += size.h + GAP;
    }
    return out;
  }, [sizes]);

  const totalHeight = sizes.length ? offsets[offsets.length - 1] + sizes[sizes.length - 1].h + GAP : 0;
  const widest = useMemo(() => sizes.reduce((max, size) => Math.max(max, size.w), 0), [sizes]);

  const pageAt = useCallback(
    (y: number) => {
      let lo = 0;
      let hi = offsets.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (offsets[mid] <= y) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    },
    [offsets],
  );

  // ── Which pages are on screen, and which one the reader is on ───────────
  const track = useCallback(() => {
    const holder = scrollRef.current;
    if (!holder || offsets.length === 0 || scale <= 0) return;
    const top = holder.scrollTop;
    const bottom = top + holder.clientHeight;
    const first = pageAt(top);
    const last = pageAt(bottom);
    setRange((cur) => (cur.first === first && cur.last === last ? cur : { first, last }));

    const height = sizes[first].h + GAP;
    anchor.current = { page: first, within: Math.min(1, Math.max(0, (top - offsets[first]) / height)) };

    // The page under a line a third of the way down; at the very end, the last.
    const atEnd = top + holder.clientHeight >= holder.scrollHeight - 2;
    const current = atEnd ? offsets.length : pageAt(top + holder.clientHeight / 3) + 1;
    if (current !== lastReported.current) {
      lastReported.current = current;
      handlers.current.onPage(current);
    }
  }, [offsets, scale, sizes, pageAt]);

  // Put the anchor back in view whenever the layout moves under it. Runs
  // before paint, so the reader never sees the jump.
  useLayoutEffect(() => {
    const holder = scrollRef.current;
    if (!holder || offsets.length === 0 || scale <= 0) return;
    const { page, within } = anchor.current;
    const size = sizes[page];
    if (!size) return;
    holder.scrollTop = offsets[page] + within * (size.h + GAP) - (page === 0 && within === 0 ? GAP : 0);
    track();
    // `track` and `sizes` change with `offsets`; listing them would re-anchor
    // on nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offsets]);

  useEffect(() => {
    const holder = scrollRef.current;
    if (!holder) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        track();
      });
    };
    holder.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      holder.removeEventListener("scroll", onScroll);
    };
  }, [track]);

  useImperativeHandle(
    ref,
    () => ({
      goTo(page: number) {
        const holder = scrollRef.current;
        const index = Math.min(Math.max(1, Math.round(page)), offsets.length) - 1;
        if (!holder || index < 0) return;
        anchor.current = { page: index, within: 0 };
        holder.scrollTop = index === 0 ? 0 : offsets[index] - GAP / 2;
      },
    }),
    [offsets],
  );

  return (
    <div
      ref={scrollRef}
      tabIndex={0}
      // Both axes: zoomed past the column, a page must be pannable.
      // `overscroll-contain` keeps a flick at the end from pulling the app.
      className="h-full w-full overflow-auto overscroll-contain bg-gray-100 outline-none dark:bg-gray-950"
    >
      {!doc || boxes.length === 0 || scale <= 0 ? (
        <div className="flex h-full items-center justify-center">
          <Spinner size={28} className="text-emerald-600" />
        </div>
      ) : (
        <div style={{ height: totalHeight, minWidth: widest + 16 }} className="relative">
          {boxes.map((box, index) => {
            const near = index >= range.first - OVERSCAN && index <= range.last + OVERSCAN;
            return (
              <div
                key={index}
                // Centred with auto margins, not a transform: a transform per
                // page asks WebKit for a compositing layer per page, and iOS
                // silently drops them past its budget.
                style={{
                  position: "absolute",
                  top: offsets[index],
                  left: 0,
                  right: 0,
                  marginInline: "auto",
                  width: sizes[index].w,
                  height: sizes[index].h,
                }}
                className="overflow-hidden rounded-sm bg-white shadow-sm"
              >
                {near && (
                  <PageCanvas
                    doc={doc}
                    index={index}
                    scale={sizes[index].s}
                    rotation={rotation}
                    box={box}
                    onMeasured={onMeasured}
                    onError={onPageError}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export default PdfView;
