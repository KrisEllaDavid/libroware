import React, { useRef, useState } from "react";
import { useQuery } from "@apollo/client";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { IMPORT_JOBS, type ImportKind, type ImportSummary } from "../../graphql/imports";
import {
  isZipFile,
  LIST_TYPES,
  MAX_LIST_BYTES,
  MAX_ZIP_BYTES,
  roomForZip,
  uploadEbooks,
  uploadList,
  ZIP_TYPES,
} from "../../utils/importFiles";
import { formatBytes } from "../settings/StorageCard";
import { useDay } from "../admin/paging";
import {
  Alert,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  PageHeader,
  Segmented,
  StackedMeta,
  Table,
  TableSkeleton,
  TableWrap,
  Tag,
  TBody,
  TD,
  TH,
  THead,
  TR,
  cn,
} from "../ui";
import ImportScreen from "./ImportScreen";
import { STATUS_TONE } from "./importText";

/*
 * The import centre: lists of members and the book catalogue brought in from
 * a spreadsheet, and e-books from a ZIP with a list that names them. An
 * import opens from its id in the address (?tab=imports&import=...), so a
 * reload or Back lands where the admin was.
 */

const ImportsPage: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const openId = new URLSearchParams(location.search).get("import");

  const open = (id: string | null) => navigate({ search: id ? `?tab=imports&import=${encodeURIComponent(id)}` : "?tab=imports" });

  if (openId) return <ImportScreen key={openId} id={openId} onBack={() => open(null)} />;

  return <ImportHome onOpen={open} />;
};

const ImportHome: React.FC<{ onOpen: (id: string) => void }> = ({ onOpen }) => {
  const { t } = useTranslation();
  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader eyebrow={t("imports.eyebrow")} title={t("imports.title")} description={t("imports.subtitle")} />
      <UploadCard onUploaded={onOpen} />
      <PastImports onOpen={onOpen} />
    </div>
  );
};

// ── Upload ───────────────────────────────────────────────────────────────────

const KINDS: ImportKind[] = ["MEMBERS", "BOOKS", "EBOOKS"];

/** What the admin last imported, to offer it first next time. */
const KIND_KEY = "libroware_import_kind";
const lastKind = (): ImportKind => {
  try {
    const kind = localStorage.getItem(KIND_KEY) as ImportKind | null;
    return kind && KINDS.includes(kind) ? kind : "MEMBERS";
  } catch {
    return "MEMBERS";
  }
};

const KIND_ICON = { MEMBERS: "users", BOOKS: "books", EBOOKS: "file" } as const;

const UploadCard: React.FC<{ onUploaded: (id: string) => void }> = ({ onUploaded }) => {
  const { t, i18n } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<ImportKind>(lastKind);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState<{ name: string; progress: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // E-books: the ZIP, and its list when it is not inside.
  const [zip, setZip] = useState<File | null>(null);
  const [list, setList] = useState<File | null>(null);
  const ebooks = kind === "EBOOKS";

  const done = (id: string) => {
    try {
      localStorage.setItem(KIND_KEY, kind);
    } catch {
      // Private browsing: nothing to remember it in.
    }
    onUploaded(id);
  };

  const sendList = async (file: File | undefined) => {
    if (!file || sending || kind === "EBOOKS") return;
    setError(null);
    if (file.size > MAX_LIST_BYTES) {
      setError(t("imports.upload.tooBig"));
      return;
    }
    setSending({ name: file.name, progress: 0 });
    try {
      done(await uploadList(kind, file, (progress) => setSending({ name: file.name, progress })));
    } catch (err) {
      setError((err as Error).message);
      setSending(null);
    }
  };

  /** Files chosen or dropped for e-books go to their place: the ZIP, or the list. */
  const take = (files: FileList | null) => {
    const all = [...(files ?? [])];
    const zips = all.filter(isZipFile);
    const lists = all.filter((f) => !isZipFile(f));
    setError(null);
    if (zips.length > 1) return setError(t("imports.upload.oneZip"));
    if (lists.length > 1) return setError(t("imports.upload.oneList"));
    if (zips[0]) setZip(zips[0]);
    if (lists[0]) setList(lists[0]);
  };

  const sendEbooks = async () => {
    if (!zip || sending) return;
    setError(null);
    if (zip.size > MAX_ZIP_BYTES) return setError(t("imports.upload.zipTooBig"));
    if (list && list.size > MAX_LIST_BYTES) return setError(t("imports.upload.tooBig"));
    setSending({ name: zip.name, progress: 0 });
    // Gigabytes are not sent to a server that cannot keep them.
    const room = await roomForZip(zip.size + (list?.size ?? 0));
    if (!room.enough) {
      setError(room.error || t("imports.upload.noRoom"));
      setSending(null);
      return;
    }
    try {
      const lang = i18n.language.startsWith("fr") ? "fr" : "en";
      done(await uploadEbooks(zip, list, lang, (progress) => setSending({ name: zip.name, progress })));
    } catch (err) {
      setError((err as Error).message);
      setSending(null);
    }
  };

  const onFiles = (files: FileList | null) => (ebooks ? take(files) : void sendList(files?.[0]));

  return (
    <Card>
      <CardHeader title={t("imports.upload.title")} description={t(ebooks ? "imports.upload.hintEbooks" : "imports.upload.hint")} />
      <div className="space-y-4 px-5 py-5 sm:px-6 sm:py-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{t("imports.upload.kind")}</span>
          <Segmented<ImportKind>
            value={kind}
            onChange={(next) => {
              if (sending) return;
              setKind(next);
              setError(null);
            }}
            options={KINDS.map((value) => ({ value, label: t(`imports.kind.${value}`) }))}
            className="self-start"
          />
        </div>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!sending) onFiles(e.dataTransfer.files);
          }}
          className={cn(
            "flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors",
            dragging ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30" : "border-gray-200 dark:border-gray-700",
          )}
        >
          {sending ? (
            <div className="w-full max-w-sm space-y-2">
              <p className="truncate text-sm font-medium text-gray-800 dark:text-gray-100">{sending.name}</p>
              <div className="h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                <div
                  className={cn("h-full rounded-full bg-emerald-500 transition-[width]", sending.progress >= 1 && "animate-pulse")}
                  style={{ width: `${Math.max(3, sending.progress * 100)}%` }}
                />
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {sending.progress >= 1
                  ? t(!ebooks ? "imports.upload.reading" : list ? "imports.upload.readingZip" : "imports.upload.readingFiles")
                  : `${Math.round(sending.progress * 100)}%`}
              </p>
            </div>
          ) : ebooks ? (
            <>
              <div className="w-full max-w-md space-y-2 text-left">
                <FileSlot
                  label={t("imports.upload.zip")}
                  file={zip}
                  empty={t("imports.upload.zipNone")}
                  onClear={() => setZip(null)}
                />
                <FileSlot
                  label={t("imports.upload.list")}
                  file={list}
                  empty={t("imports.upload.listNone")}
                  onClear={() => setList(null)}
                />
              </div>
              <p className="hidden text-sm text-gray-600 dark:text-gray-300 sm:block">{t("imports.upload.dropEbooks")}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant={zip ? "secondary" : "primary"} icon="file" onClick={() => inputRef.current?.click()}>
                  {t(zip ? "imports.upload.chooseOther" : "imports.upload.chooseZip")}
                </Button>
                {zip && (
                  <Button variant="primary" icon="upload" onClick={() => void sendEbooks()}>
                    {t("imports.upload.send")}
                  </Button>
                )}
              </div>
              <p className="max-w-md text-xs text-gray-500 dark:text-gray-400">{t("imports.upload.needsEbooks")}</p>
            </>
          ) : (
            <>
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
                <Icon name="upload" size={22} />
              </span>
              <p className="hidden text-sm text-gray-600 dark:text-gray-300 sm:block">{t("imports.upload.drop")}</p>
              <Button variant="primary" icon="file" onClick={() => inputRef.current?.click()}>
                {t("imports.upload.choose")}
              </Button>
              <p className="max-w-md text-xs text-gray-500 dark:text-gray-400">
                {t(kind === "BOOKS" ? "imports.upload.needsBooks" : "imports.upload.needs")}
              </p>
            </>
          )}
          <input
            ref={inputRef}
            type="file"
            accept={ebooks ? `${ZIP_TYPES},${LIST_TYPES}` : LIST_TYPES}
            multiple={ebooks}
            hidden
            onChange={(e) => {
              onFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
        {error && (
          <Alert tone="danger" title={t("imports.upload.failed")}>
            {error}
          </Alert>
        )}
      </div>
    </Card>
  );
};

/** A file chosen for an e-books upload, or what happens without one. */
const FileSlot: React.FC<{ label: string; file: File | null; empty: string; onClear: () => void }> = ({ label, file, empty, onClear }) => {
  const { t, i18n } = useTranslation();
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg border px-3 py-2.5",
        file ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-900 dark:bg-emerald-950/20" : "border-gray-200 dark:border-gray-800",
      )}
    >
      <Icon name={file ? "checkCircle" : "file"} size={18} className={cn("shrink-0", file ? "text-emerald-600 dark:text-emerald-400" : "text-gray-400")} />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">{label}</p>
        <p className={cn("truncate text-sm", file ? "font-medium text-gray-900 dark:text-white" : "text-gray-500 dark:text-gray-400")}>
          {file ? file.name : empty}
          {file && <span className="font-normal text-gray-500 dark:text-gray-400"> · {formatBytes(file.size, i18n.language)}</span>}
        </p>
      </div>
      {file && <IconButton icon="close" label={t("imports.upload.remove", { name: file.name })} size="sm" onClick={onClear} />}
    </div>
  );
};

// ── Earlier imports ──────────────────────────────────────────────────────────

const PastImports: React.FC<{ onOpen: (id: string) => void }> = ({ onOpen }) => {
  const { t } = useTranslation();
  const day = useDay(true);
  const { data, loading, error, refetch } = useQuery<{ importJobs: ImportSummary[] }>(IMPORT_JOBS, {
    fetchPolicy: "cache-and-network",
  });
  const jobs = data?.importJobs ?? [];

  const summary = (job: ImportSummary) => {
    if (job.status === "DRAFT") return t("imports.list.rows", { count: job.total });
    const parts = [
      job.created && t("imports.counts.created", { count: job.created }),
      job.updated && t("imports.counts.updated", { count: job.updated }),
      job.failed && t("imports.counts.failed", { count: job.failed }),
      job.deactivated && t("imports.counts.deactivated", { count: job.deactivated }),
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : t("imports.counts.nothing");
  };

  const body = () => {
    if (error && !data) return <ErrorState compact title={t("imports.list.loadFailed")} message={error.message} onRetry={() => refetch()} />;
    if (loading && !data) return <TableSkeleton rows={3} cols={4} />;
    if (jobs.length === 0) {
      return <EmptyState compact icon="upload" title={t("imports.list.empty")} description={t("imports.list.emptyHint")} />;
    }
    return (
      <TableWrap>
        <Table>
          <THead>
            <TR className="hover:bg-transparent dark:hover:bg-transparent">
              <TH>{t("imports.list.file")}</TH>
              <TH hideBelow="md">{t("imports.list.result")}</TH>
              <TH hideBelow="lg">{t("imports.list.when")}</TH>
              <TH>{t("imports.list.status")}</TH>
            </TR>
          </THead>
          <TBody>
            {jobs.map((job) => (
              <TR key={job.id} className="cursor-pointer" onClick={() => onOpen(job.id)}>
                <TD className="max-w-[18rem]">
                  <div className="flex min-w-0 items-center gap-2">
                    <span title={t(`imports.kind.${job.kind}`)} className="shrink-0 text-gray-400 dark:text-gray-500">
                      <Icon name={KIND_ICON[job.kind]} size={15} />
                      <span className="sr-only">{t(`imports.kind.${job.kind}`)}</span>
                    </span>
                    <button
                      type="button"
                      className="block min-w-0 max-w-full truncate text-left font-medium text-gray-900 hover:underline focus-visible:underline dark:text-white"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpen(job.id);
                      }}
                    >
                      {job.fileName}
                    </button>
                  </div>
                  <StackedMeta showBelow="md">{summary(job)}</StackedMeta>
                  <StackedMeta showBelow="lg">{day(job.createdAt)}</StackedMeta>
                </TD>
                <TD hideBelow="md" className="text-sm">
                  {summary(job)}
                </TD>
                <TD hideBelow="lg" className="whitespace-nowrap text-gray-500 dark:text-gray-400">
                  <p>{day(job.createdAt)}</p>
                  {job.createdBy && (
                    <p className="text-xs">
                      {t("imports.list.by", { name: `${job.createdBy.firstName} ${job.createdBy.lastName}` })}
                    </p>
                  )}
                </TD>
                <TD>
                  <Tag tone={STATUS_TONE[job.status]} dot>
                    {job.status === "RUNNING"
                      ? t("imports.status.RUNNING_AT", { done: job.processed, total: job.total })
                      : t(`imports.status.${job.status}`)}
                  </Tag>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>
    );
  };

  return (
    <Card>
      <CardHeader title={t("imports.list.title")} />
      {body()}
    </Card>
  );
};

export default ImportsPage;
