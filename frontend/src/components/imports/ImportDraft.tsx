import React, { useEffect, useRef, useState } from "react";
import { useApolloClient, useMutation, useQuery } from "@apollo/client";
import { useTranslation } from "react-i18next";
import Modal from "../Modal";
import Pagination from "../common/Pagination";
import { useInstitution } from "../../context/InstitutionContext";
import { useToast } from "../../context/ToastContext";
import type { MemberCategory } from "../../types";
import { CATEGORIES, categoryLabel } from "../members/memberFields";
import { usePage, useKeepPageInRange } from "../admin/paging";
import {
  CHOOSE_IMPORT_SHEET,
  EDIT_IMPORT_ROW,
  FIELDS_OF,
  IMPORT_PREVIEW,
  MAP_IMPORT_COLUMNS,
  PASSWORD_PARTS,
  START_IMPORT,
  type BookCopiesMode,
  type BookImportOptions,
  type BookRowsAre,
  type EbookImportOptions,
  type ImportField,
  type ImportJob,
  type ImportOutcome,
  type ImportPreview,
  type ImportRow,
  type MemberImportOptions,
  type PasswordMode,
} from "../../graphql/imports";
import {
  Alert,
  Button,
  Card,
  CardHeader,
  Checkbox,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  Input,
  Segmented,
  Select,
  TableSkeleton,
  Table,
  TableWrap,
  Tag,
  TBody,
  TD,
  TH,
  THead,
  TR,
  cn,
} from "../ui";
import { downloadImportFile, replaceImportList, LIST_TYPES, MAX_LIST_BYTES } from "../../utils/importFiles";
import { formatBytes } from "../settings/StorageCard";
import { fieldLabel, fileLanguage, messageText, OUTCOME_TONE } from "./importText";

const PAGE_SIZE = 25;
type Filter = "ALL" | ImportOutcome;

/** As the API reads a password rule (services/imports/members.ts). */
const PART = /\{([A-Z0-9]+)\}/g;
type PatternProblem = "EMPTY" | "TOO_LONG" | "UNKNOWN" | "BRACE";

function patternProblem(pattern: string): PatternProblem | null {
  const p = pattern.trim();
  if (!p) return "EMPTY";
  if (p.length > 60) return "TOO_LONG";
  const used = [...p.matchAll(PART)].map((m) => m[1]!);
  if (used.some((part) => !(PASSWORD_PARTS as readonly string[]).includes(part))) return "UNKNOWN";
  if (/[{}]/.test(p.replace(PART, ""))) return "BRACE";
  return null;
}

/** "Prénom" and "prenom", "E-mail" and "Email": a heading that already names its field. */
const plainWords = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
const sameWords = (a: string, b: string) => plainWords(a) === plainWords(b);

/** Options as the API takes them back (no __typename). */
const asInput = (o: MemberImportOptions | null): MemberImportOptions => ({
  category: o?.category ?? "STUDENT",
  passwordMode: o?.passwordMode ?? "RANDOM",
  passwordPattern: o?.passwordPattern ?? "",
  rollover: o?.rollover ?? false,
});
const asBookInput = (o: BookImportOptions | null): BookImportOptions => ({
  rowsAre: o?.rowsAre ?? "TITLES",
  copies: o?.copies ?? "TOTAL",
});
const asEbookInput = (o: EbookImportOptions | null): EbookImportOptions => ({
  access: o?.access ?? "ONLINE",
  watermark: o?.watermark ?? true,
});

/** The file's name without its folders. */
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * A list being prepared: which columns fill which fields, the import's
 * options, and the check of every row (a dry run: nothing is written until
 * the admin starts the import).
 */
const ImportDraft: React.FC<{ job: ImportJob }> = ({ job }) => {
  const { t } = useTranslation();
  const { addToast } = useToast();

  const { kind } = job;
  const members = kind === "MEMBERS";
  const [mapping, setMapping] = useState<(ImportField | null)[]>(() => job.columns.map((c) => c.field));
  const [options, setOptions] = useState<MemberImportOptions>(() => asInput(job.options));
  const [bookOptions, setBookOptions] = useState<BookImportOptions>(() => asBookInput(job.bookOptions));
  const [ebookOptions, setEbookOptions] = useState<EbookImportOptions>(() => asEbookInput(job.ebookOptions));
  // The rule as typed; options.passwordPattern is the last one that was valid.
  const [pattern, setPattern] = useState(job.options?.passwordPattern ?? "");
  const [saveError, setSaveError] = useState<string | null>(null);

  const [mapColumns, { loading: saving }] = useMutation(MAP_IMPORT_COLUMNS, {
    refetchQueries: ["ImportPreview"],
    awaitRefetchQueries: true,
  });

  const save = async (
    nextMapping: (ImportField | null)[],
    nextOptions: MemberImportOptions = options,
    nextBookOptions: BookImportOptions = bookOptions,
    nextEbookOptions: EbookImportOptions = ebookOptions,
  ) => {
    setSaveError(null);
    try {
      await mapColumns({
        variables: {
          id: job.id,
          mapping: nextMapping,
          options: members ? nextOptions : null,
          bookOptions: kind === "BOOKS" ? nextBookOptions : null,
          ebookOptions: kind === "EBOOKS" ? nextEbookOptions : null,
        },
      });
    } catch (err) {
      setSaveError((err as Error).message);
    }
  };

  const chooseField = (column: number, field: ImportField | null) => {
    // One column per field: choosing a field another column had takes it from that column.
    const next = mapping.map((current, i) => (i === column ? field : field && current === field ? null : current));
    setMapping(next);
    void save(next);
  };

  const changeOptions = (change: Partial<MemberImportOptions>) => {
    const next = { ...options, ...change };
    setOptions(next);
    void save(mapping, next);
  };

  const changeBookOptions = (change: Partial<BookImportOptions>) => {
    const next = { ...bookOptions, ...change };
    setBookOptions(next);
    void save(mapping, options, next);
  };

  const changeEbookOptions = (change: Partial<EbookImportOptions>) => {
    const next = { ...ebookOptions, ...change };
    setEbookOptions(next);
    void save(mapping, options, bookOptions, next);
  };

  // A rule is saved once typing pauses, and only when it can be read.
  const problem = members && options.passwordMode === "PATTERN" ? patternProblem(pattern) : null;
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    if (!members || options.passwordMode !== "PATTERN" || patternProblem(pattern) || pattern.trim() === options.passwordPattern) return;
    const timer = setTimeout(() => changeOptions({ passwordPattern: pattern.trim() }), 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pattern, options.passwordMode]);

  // ── The check ──
  const [filter, setFilter] = useState<Filter>("ALL");
  const [page, setPage] = usePage([filter]);
  const { data, previousData, loading, error, refetch } = useQuery<{ importPreview: ImportPreview }>(IMPORT_PREVIEW, {
    variables: { id: job.id, outcome: filter === "ALL" ? null : filter, skip: page * PAGE_SIZE, take: PAGE_SIZE },
    // Not cached: the check changes with every edit, can be long, and the
    // cache is kept in localStorage. (Cached, two filters' rows under one
    // object kept replacing each other, and refetched each other endlessly.)
    fetchPolicy: "no-cache",
  });
  const preview = (data ?? previousData)?.importPreview;
  useKeepPageInRange(preview?.rowsCount, PAGE_SIZE, page, setPage);

  // ── Starting ──
  const [startImport, { loading: starting }] = useMutation(START_IMPORT);
  const [confirmingRollover, setConfirmingRollover] = useState(false);
  const start = async (confirmRollover: boolean) => {
    try {
      // The job comes back RUNNING: the screen turns to its progress.
      await startImport({ variables: { id: job.id, confirmRollover } });
    } catch (err) {
      addToast((err as Error).message, "error");
      throw err;
    }
  };

  const has = (field: ImportField) => mapping.includes(field);
  const rollover = members && options.rollover;
  // What a list cannot do without (blocks the start), and what it should have (a warning).
  const missing = {
    MEMBERS: !has("FULL_NAME") && !has("LAST_NAME") ? "missingName" : null,
    BOOKS: !has("ISBN") ? "missingIsbn" : null,
    EBOOKS: !has("FILE") ? "missingFile" : !has("ISBN") ? "missingIsbn" : null,
  }[kind];
  const lacking = members ? (!has("MATRICULE") && !has("EMAIL") ? "missingSignIn" : null) : !has("TITLE") ? "missingTitle" : null;
  const toDo = preview ? preview.create + preview.update : 0;
  const canStart = !!preview && !saving && !problem && !missing && (toDo > 0 || rollover);

  return (
    <div className="space-y-6">
      {job.archive && <ArchiveCard job={job} />}
      {/* A list made from the files has no title rows or other sheets to choose from. */}
      {(!job.archive || job.archive.list) && <SourceCard job={job} />}

      {/* ── Columns ── */}
      <Card>
        <CardHeader title={t("imports.columns.title")} description={t("imports.columns.hint")} />
        <div className="space-y-4 px-5 py-5 sm:px-6 sm:py-6">
          {(missing || lacking) && <Alert tone="warning">{t(`imports.columns.${missing ?? lacking}`)}</Alert>}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {job.columns.map((column) => {
              const field = mapping[column.index] ?? null;
              return (
                <div
                  key={column.index}
                  className={cn(
                    "rounded-xl border p-3.5 transition-colors",
                    field
                      ? "border-emerald-200 bg-emerald-50/40 dark:border-emerald-900 dark:bg-emerald-950/20"
                      : "border-gray-200 dark:border-gray-800",
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md bg-gray-100 px-1 font-mono text-xs font-semibold text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                      {column.letter}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-gray-900 dark:text-white" title={column.heading}>
                        {column.heading || t("imports.columns.noHeading")}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400" title={column.samples.join(", ")}>
                        {column.samples.length ? column.samples.join(" · ") : t("imports.columns.empty")}
                      </p>
                    </div>
                  </div>
                  <Select
                    aria-label={t("imports.columns.fieldFor", { column: column.heading || column.letter })}
                    value={field ?? ""}
                    onChange={(e) => chooseField(column.index, (e.target.value || null) as ImportField | null)}
                    wrapperClassName="mt-3"
                  >
                    <option value="">{t("imports.columns.leaveOut")}</option>
                    {FIELDS_OF[job.kind].map((f) => (
                      <option key={f} value={f}>
                        {fieldLabel(t, f)}
                      </option>
                    ))}
                  </Select>
                </div>
              );
            })}
          </div>
        </div>
      </Card>

      {/* ── Options ── */}
      {kind === "EBOOKS" ? (
        <EbookOptionsCard options={ebookOptions} onChange={changeEbookOptions} />
      ) : kind === "BOOKS" ? (
        <BookOptionsCard options={bookOptions} onChange={changeBookOptions} />
      ) : (
        <OptionsCard
          options={options}
          pattern={pattern}
          problem={problem}
          preview={preview}
          onPattern={setPattern}
          onChange={changeOptions}
        />
      )}

      {saveError && (
        <Alert tone="danger" title={t("imports.saveFailed")}>
          {saveError}
        </Alert>
      )}

      {/* ── The check ── */}
      <Card>
        <CardHeader title={t("imports.check.title")} description={t("imports.check.hint")} />
        <div className="overflow-x-auto border-b border-gray-200 px-5 py-3 scrollbar-none dark:border-gray-800 sm:px-6">
          <Segmented<Filter>
            size="sm"
            value={filter}
            onChange={setFilter}
            className="whitespace-nowrap"
            options={(["ALL", "CREATE", "UPDATE", "UNCHANGED", "ERROR", "EXCLUDED"] as Filter[]).map((value) => ({
              value,
              label: t(`imports.check.filter.${value}`, {
                count: !preview
                  ? 0
                  : value === "ALL"
                    ? job.rowCount
                    : preview[({ CREATE: "create", UPDATE: "update", UNCHANGED: "unchanged", ERROR: "error", EXCLUDED: "excluded" } as const)[value]],
              }),
            }))}
          />
        </div>
        {preview && preview.unlistedCount > 0 && (
          <div className="border-b border-gray-200 px-5 py-4 dark:border-gray-800 sm:px-6">
            <UnlistedFiles names={preview.unlistedFiles} count={preview.unlistedCount} />
          </div>
        )}
        {error && !preview ? (
          <ErrorState compact title={t("imports.check.failed")} message={error.message} onRetry={() => refetch()} />
        ) : !preview ? (
          <TableSkeleton rows={5} cols={4} />
        ) : preview.rows.length === 0 ? (
          <EmptyState compact icon="check" title={t("imports.check.none")} />
        ) : (
          <div className={cn("transition-opacity", loading && "opacity-60")}>
            <PreviewRows job={job} rows={preview.rows} />
            <Pagination page={page} pageSize={PAGE_SIZE} total={preview.rowsCount} onPage={setPage} />
          </div>
        )}
      </Card>

      {/* ── Start ── */}
      <div className="safe-bottom sticky bottom-0 z-10 -mx-4 border-t border-gray-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-gray-800 dark:bg-gray-900/95 sm:static sm:mx-0 sm:rounded-xl sm:border sm:px-5 sm:py-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 text-sm">
            {preview ? (
              <>
                <p className="font-medium text-gray-900 dark:text-white">
                  {t(kind === "EBOOKS" ? "imports.start.summaryEbooks" : "imports.start.summary", { create: preview.create, update: preview.update })}
                </p>
                {(preview.error > 0 || rollover) && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {[
                      preview.error > 0 && t("imports.start.errorsLeft", { count: preview.error }),
                      rollover && t("imports.start.rollover", { count: preview.rolloverCount }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
              </>
            ) : (
              <p className="text-gray-500 dark:text-gray-400">{t("imports.start.checking")}</p>
            )}
          </div>
          <Button
            variant="primary"
            icon="upload"
            loading={starting}
            disabled={!canStart}
            onClick={() => (rollover ? setConfirmingRollover(true) : void start(false).catch(() => {}))}
            className="w-full sm:w-auto"
          >
            {t("imports.start.button")}
          </Button>
        </div>
      </div>

      <Modal
        isOpen={confirmingRollover}
        type="warning"
        title={t("imports.rollover.confirmTitle", { count: preview?.rolloverCount ?? 0 })}
        message={t("imports.rollover.confirmText")}
        confirmText={t("imports.rollover.confirm")}
        cancelText={t("common.cancel", "Cancel")}
        showToast={false}
        confirmDisabled={starting}
        onConfirm={() => start(true)}
        onCancel={() => setConfirmingRollover(false)}
      />
    </div>
  );
};

// ── Sheet and headings ───────────────────────────────────────────────────────

const SourceCard: React.FC<{ job: ImportJob }> = ({ job }) => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [open, setOpen] = useState(false);
  const [chooseSheet, { loading }] = useMutation(CHOOSE_IMPORT_SHEET, { refetchQueries: ["ImportPreview"] });

  const choose = async (sheet: number, headerRow: number | null) => {
    try {
      await chooseSheet({ variables: { id: job.id, sheet, headerRow } });
    } catch (err) {
      addToast((err as Error).message, "error");
    }
  };

  return (
    <Card>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400">
          <Icon name="file" size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-gray-900 dark:text-white">
            {job.sheetNames.length > 1
              ? t("imports.source.sheetAndRow", { sheet: job.sheetNames[job.sheet], row: job.topLines[job.headerRow] ?? job.headerRow + 1 })
              : t("imports.source.row", { row: job.topLines[job.headerRow] ?? job.headerRow + 1 })}
          </span>
          <span className="block text-xs text-gray-500 dark:text-gray-400">{t("imports.source.hint")}</span>
        </span>
        <Icon name="chevronDown" size={18} className={cn("shrink-0 text-gray-400 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-4 border-t border-gray-200 px-5 py-4 dark:border-gray-800 sm:px-6">
          {job.sheetNames.length > 1 && (
            <Select
              label={t("imports.source.sheet")}
              value={job.sheet}
              disabled={loading}
              onChange={(e) => void choose(Number(e.target.value), null)}
              wrapperClassName="sm:max-w-xs"
            >
              {job.sheetNames.map((name, i) => (
                <option key={i} value={i}>
                  {name}
                </option>
              ))}
            </Select>
          )}
          <div>
            <p className="mb-2 text-sm font-medium text-gray-800 dark:text-gray-200">{t("imports.source.whichRow")}</p>
            <div className="overflow-hidden rounded-lg border border-gray-200 dark:border-gray-800" role="radiogroup">
              {job.topRows.map((cells, i) => {
                const chosen = i === job.headerRow;
                return (
                  <label
                    key={i}
                    className={cn(
                      "flex cursor-pointer items-center gap-3 border-b border-gray-100 px-3 py-2 text-sm last:border-b-0 dark:border-gray-800",
                      chosen ? "bg-emerald-50 dark:bg-emerald-950/30" : "hover:bg-gray-50 dark:hover:bg-gray-800/50",
                      i > job.headerRow && "text-gray-500 dark:text-gray-400",
                    )}
                  >
                    <input
                      type="radio"
                      name={`heading-row-${job.id}`}
                      checked={chosen}
                      disabled={loading}
                      onChange={() => void choose(job.sheet, i)}
                      className="h-4 w-4 shrink-0 text-emerald-600 focus:ring-emerald-500/30"
                    />
                    <span className="w-6 shrink-0 text-right font-mono text-xs text-gray-400">{job.topLines[i] ?? i + 1}</span>
                    <span className={cn("min-w-0 flex-1 truncate", chosen && "font-semibold text-gray-900 dark:text-white")}>
                      {cells.filter(Boolean).join("  ·  ") || "—"}
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">{t("imports.source.lost")}</p>
          </div>
        </div>
      )}
    </Card>
  );
};

// ── Options ──────────────────────────────────────────────────────────────────

const OptionsCard: React.FC<{
  options: MemberImportOptions;
  pattern: string;
  problem: PatternProblem | null;
  preview: ImportPreview | undefined;
  onPattern: (pattern: string) => void;
  onChange: (change: Partial<MemberImportOptions>) => void;
}> = ({ options, pattern, problem, preview, onPattern, onChange }) => {
  const { t } = useTranslation();
  const { institution } = useInstitution();
  const days = institution?.initialPasswordDays ?? 30;
  const patternRef = useRef<HTMLInputElement>(null);

  const addPart = (part: string) => {
    const input = patternRef.current;
    const at = input?.selectionStart ?? pattern.length;
    const next = `${pattern.slice(0, at)}{${part}}${pattern.slice(input?.selectionEnd ?? at)}`;
    onPattern(next);
    requestAnimationFrame(() => {
      input?.focus();
      const caret = at + part.length + 2;
      input?.setSelectionRange(caret, caret);
    });
  };

  const strength = preview?.passwordStrength;

  return (
    <Card>
      <CardHeader title={t("imports.options.title")} />
      <div className="space-y-6 px-5 py-5 sm:px-6 sm:py-6">
        <Select
          label={t("imports.options.category")}
          hint={t("imports.options.categoryHint")}
          value={options.category}
          onChange={(e) => onChange({ category: e.target.value as MemberCategory })}
          wrapperClassName="sm:max-w-xs"
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {categoryLabel(t, c)}
            </option>
          ))}
        </Select>

        <div className="space-y-3">
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{t("imports.options.passwords")}</p>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{t("imports.options.passwordsHint", { count: days })}</p>
          </div>
          <Segmented<PasswordMode>
            value={options.passwordMode}
            onChange={(passwordMode) => onChange({ passwordMode })}
            options={[
              { value: "RANDOM", label: t("imports.options.random") },
              { value: "PATTERN", label: t("imports.options.pattern") },
            ]}
          />
          {options.passwordMode === "RANDOM" ? (
            <p className="text-sm text-gray-600 dark:text-gray-300">
              {t("imports.options.randomHint")}
              {preview?.passwordExample && (
                <>
                  {" "}
                  {t("imports.options.forExample")}{" "}
                  <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[0.8125rem] dark:bg-gray-800">{preview.passwordExample}</code>
                </>
              )}
            </p>
          ) : (
            <div className="space-y-2.5">
              <Input
                ref={patternRef}
                label={t("imports.options.rule")}
                value={pattern}
                onChange={(e) => onPattern(e.target.value)}
                error={problem ? t(`imports.options.problem.${problem}`) : null}
                className="font-mono"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                wrapperClassName="sm:max-w-md"
              />
              <div className="flex flex-wrap gap-1.5">
                {PASSWORD_PARTS.map((part) => (
                  <button
                    key={part}
                    type="button"
                    onClick={() => addPart(part)}
                    title={t(`imports.options.parts.${part}`)}
                    className="rounded-md border border-gray-200 bg-white px-2 py-1 font-mono text-xs text-gray-700 transition-colors hover:border-emerald-400 hover:text-emerald-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:border-emerald-600 dark:hover:text-emerald-300"
                  >
                    {`{${part}}`}
                  </button>
                ))}
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">{t("imports.options.partsHint")}</p>
              {!problem && preview?.passwordExample && (
                <p className="text-sm text-gray-600 dark:text-gray-300">
                  {t("imports.options.example")}{" "}
                  <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[0.8125rem] dark:bg-gray-800">{preview.passwordExample}</code>
                </p>
              )}
              {!problem && strength && (
                <Alert tone={strength === "SAME_FOR_ALL" ? "danger" : "warning"} title={t(`imports.options.strength.${strength}.title`)}>
                  {t(`imports.options.strength.${strength}.text`)}
                </Alert>
              )}
            </div>
          )}
        </div>

        <div className="space-y-3 border-t border-gray-100 pt-5 dark:border-gray-800">
          <Checkbox
            checked={options.rollover}
            onChange={(e) => onChange({ rollover: e.target.checked })}
            label={t("imports.rollover.label")}
            description={t("imports.rollover.hint")}
          />
          {options.rollover && preview && (
            <Alert tone={preview.rolloverCount ? "warning" : "info"} title={t("imports.rollover.count", { count: preview.rolloverCount })}>
              {preview.rolloverCount > 0 && (
                <p>
                  {preview.rolloverSample
                    .slice(0, 6)
                    .map((s) => `${s.firstName} ${s.lastName}${s.matricule ? ` (${s.matricule})` : ""}`)
                    .join(", ")}
                  {preview.rolloverCount > 6 && ` ${t("imports.rollover.more", { count: preview.rolloverCount - 6 })}`}
                </p>
              )}
              <p className={preview.rolloverCount ? "mt-1" : undefined}>{t("imports.rollover.nothingDeleted")}</p>
            </Alert>
          )}
        </div>
      </div>
    </Card>
  );
};

/** A books import's options: what a row is, and what its copies mean. */
const BookOptionsCard: React.FC<{
  options: BookImportOptions;
  onChange: (change: Partial<BookImportOptions>) => void;
}> = ({ options, onChange }) => {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader title={t("imports.options.title")} />
      <div className="space-y-6 px-5 py-5 sm:px-6 sm:py-6">
        <div className="space-y-3">
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{t("imports.bookOptions.rowsAre")}</p>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{t(`imports.bookOptions.rowsAreHint.${options.rowsAre}`)}</p>
          </div>
          <Segmented<BookRowsAre>
            value={options.rowsAre}
            onChange={(rowsAre) => onChange({ rowsAre })}
            options={[
              { value: "TITLES", label: t("imports.bookOptions.TITLES") },
              { value: "COPIES", label: t("imports.bookOptions.COPIES") },
            ]}
          />
        </div>
        <div className="space-y-3 border-t border-gray-100 pt-5 dark:border-gray-800">
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{t("imports.bookOptions.copies")}</p>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{t(`imports.bookOptions.copiesHint.${options.copies}`)}</p>
          </div>
          <Segmented<BookCopiesMode>
            value={options.copies}
            onChange={(copies) => onChange({ copies })}
            options={[
              { value: "TOTAL", label: t("imports.bookOptions.TOTAL") },
              { value: "ADD", label: t("imports.bookOptions.ADD") },
            ]}
          />
          <p className="text-xs text-gray-500 dark:text-gray-400">{t("imports.bookOptions.neverRemoved")}</p>
        </div>
      </div>
    </Card>
  );
};

/** An e-books import's options: what readers may do with the books it adds. */
const EbookOptionsCard: React.FC<{
  options: EbookImportOptions;
  onChange: (change: Partial<EbookImportOptions>) => void;
}> = ({ options, onChange }) => {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader title={t("imports.options.title")} description={t("imports.ebookOptions.hint")} />
      <div className="space-y-6 px-5 py-5 sm:px-6 sm:py-6">
        <div className="space-y-3">
          <p className="text-sm font-medium text-gray-800 dark:text-gray-200">{t("imports.ebookOptions.access")}</p>
          <Segmented<EbookImportOptions["access"]>
            value={options.access}
            onChange={(access) => onChange({ access })}
            options={[
              { value: "ONLINE", label: t("imports.ebookOptions.ONLINE") },
              { value: "DOWNLOAD", label: t("imports.ebookOptions.DOWNLOAD") },
            ]}
          />
        </div>
        <div className="border-t border-gray-100 pt-5 dark:border-gray-800">
          <Checkbox
            checked={options.watermark}
            onChange={(e) => onChange({ watermark: e.target.checked })}
            label={t("imports.ebookOptions.watermark")}
            description={t("imports.ebookOptions.watermarkHint")}
          />
        </div>
      </div>
    </Card>
  );
};

/** The ZIP of an e-books import and its list: download the list to complete it, or send another. */
const ArchiveCard: React.FC<{ job: ImportJob }> = ({ job }) => {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const client = useApolloClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"xlsx" | "csv" | "replace" | null>(null);
  const archive = job.archive!;

  const download = async (format: "xlsx" | "csv") => {
    setBusy(format);
    try {
      await downloadImportFile(job.id, "list", format, fileLanguage(i18n.language));
    } catch (err) {
      addToast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const replace = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_LIST_BYTES) return addToast(t("imports.upload.tooBig"), "error");
    setBusy("replace");
    try {
      await replaceImportList(job.id, file);
      // Headings, columns and rows all change: the screen reads them again.
      await client.refetchQueries({ include: ["ImportJob", "ImportPreview"] });
      addToast(t("imports.archive.replaced", { name: file.name }), "success");
    } catch (err) {
      addToast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader title={t("imports.archive.title")} description={t("imports.archive.hint")} />
      <div className="space-y-4 px-5 py-5 sm:px-6 sm:py-6">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="min-w-0 rounded-lg border border-gray-200 px-3.5 py-3 dark:border-gray-800">
            <dt className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">{t("imports.upload.zip")}</dt>
            <dd className="mt-0.5 truncate font-medium text-gray-900 dark:text-white" title={archive.name}>
              {archive.name}
            </dd>
            <dd className="text-xs text-gray-500 dark:text-gray-400">
              {archive.size == null
                ? t("imports.archive.gone")
                : [t("imports.archive.files", { count: archive.files }), formatBytes(archive.size, i18n.language)].join(" · ")}
            </dd>
          </div>
          <div className="min-w-0 rounded-lg border border-gray-200 px-3.5 py-3 dark:border-gray-800">
            <dt className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">{t("imports.upload.list")}</dt>
            <dd className="mt-0.5 truncate font-medium text-gray-900 dark:text-white" title={archive.list ?? undefined}>
              {archive.list ?? t("imports.archive.made")}
            </dd>
            <dd className="text-xs text-gray-500 dark:text-gray-400">{t("imports.rowsInList", { count: job.rowCount })}</dd>
          </div>
        </dl>
        {!archive.list && <p className="text-sm text-gray-600 dark:text-gray-300">{t("imports.archive.madeHint")}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" icon="download" loading={busy === "xlsx"} disabled={!!busy} onClick={() => void download("xlsx")}>
            {t("imports.archive.downloadXlsx")}
          </Button>
          <Button variant="secondary" size="sm" icon="download" loading={busy === "csv"} disabled={!!busy} onClick={() => void download("csv")}>
            {t("imports.archive.downloadCsv")}
          </Button>
          <Button variant="secondary" size="sm" icon="upload" loading={busy === "replace"} disabled={!!busy} onClick={() => inputRef.current?.click()}>
            {t("imports.archive.replace")}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept={LIST_TYPES}
            hidden
            onChange={(e) => {
              void replace(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>
      </div>
    </Card>
  );
};

/** Files of the ZIP that no row names: nothing will become of them. */
const UnlistedFiles: React.FC<{ names: string[]; count: number }> = ({ names, count }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const shown = open ? names : names.slice(0, 5);
  return (
    <Alert tone="warning" title={t("imports.unlisted.title", { count })}>
      <p>{t("imports.unlisted.text")}</p>
      <ul className="mt-2 space-y-0.5 font-mono text-xs">
        {shown.map((name) => (
          <li key={name} className="break-all">
            {name}
          </li>
        ))}
      </ul>
      {(names.length > 5 || count > names.length) && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="mt-2 text-xs font-medium text-amber-800 underline-offset-2 hover:underline dark:text-amber-200"
        >
          {open ? t("imports.unlisted.less") : t("imports.unlisted.more", { count: count - 5 })}
        </button>
      )}
    </Alert>
  );
};

// ── Rows ─────────────────────────────────────────────────────────────────────

const SEVERITY_ICON = { ERROR: "alert", WARNING: "warning", INFO: "info" } as const;
const SEVERITY_COLOUR = {
  ERROR: "text-red-600 dark:text-red-400",
  WARNING: "text-amber-600 dark:text-amber-400",
  INFO: "text-blue-600 dark:text-blue-400",
} as const;

const Messages: React.FC<{ row: ImportRow }> = ({ row }) => {
  const { t } = useTranslation();
  if (row.messages.length === 0) return null;
  return (
    <ul className="space-y-1">
      {row.messages.map((m, i) => (
        <li key={i} className="flex items-start gap-1.5 text-xs leading-snug">
          <Icon name={SEVERITY_ICON[m.severity]} size={13} className={cn("mt-px shrink-0", SEVERITY_COLOUR[m.severity])} />
          <span className="text-gray-600 dark:text-gray-300">{messageText(t, m)}</span>
        </li>
      ))}
    </ul>
  );
};

const PreviewRows: React.FC<{ job: ImportJob; rows: ImportRow[] }> = ({ job, rows }) => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [editing, setEditing] = useState<ImportRow | null>(null);
  const [toggling, setToggling] = useState<number | null>(null);
  const [editRow] = useMutation(EDIT_IMPORT_ROW, { refetchQueries: ["ImportPreview"], awaitRefetchQueries: true });

  const toggle = async (row: ImportRow) => {
    setToggling(row.index);
    try {
      await editRow({ variables: { id: job.id, index: row.index, excluded: row.outcome !== "EXCLUDED" } });
    } catch (err) {
      addToast((err as Error).message, "error");
    } finally {
      setToggling(null);
    }
  };

  const books = job.kind !== "MEMBERS";
  const says = (row: ImportRow, code: string) => row.messages.some((m) => m.code === code);
  const outcomeLabel = (row: ImportRow) => {
    if (row.outcome === "UPDATE" && row.changes.length === 0) return t("imports.outcome.REACTIVATE");
    if (row.outcome === "UNCHANGED" && says(row, "COPY_OF_LINE")) return t("imports.outcome.COPY");
    if (row.outcome === "UNCHANGED" && says(row, "FILE_ALREADY_THERE")) return t("imports.outcome.ALREADY_THERE");
    if (row.outcome === "CREATE" && says(row, "VOLUME_OF_LINE")) return t("imports.outcome.VOLUME");
    return t(`imports.outcome.${row.outcome}`);
  };
  /** Who or what the row is, and the line under it. */
  const who = (row: ImportRow): [string, string] => {
    if (!row.book) return [`${row.lastName ?? ""} ${row.firstName ?? ""}`.trim(), [row.matricule, row.email].filter(Boolean).join(" · ")];
    if (job.kind === "EBOOKS") {
      const file = row.book.file ? baseName(row.book.file) : row.cells[job.columns.find((c) => c.field === "FILE")?.index ?? -1];
      return [row.book.title, [row.book.isbn, [file, row.book.label].filter(Boolean).join(", ")].filter(Boolean).join(" · ")];
    }
    return [row.book.title, [row.book.isbn, row.book.authors.join(", ")].filter(Boolean).join(" · ")];
  };

  return (
    <>
      <TableWrap>
        <Table>
          <THead>
            <TR className="hover:bg-transparent dark:hover:bg-transparent">
              <TH hideBelow="sm" className="w-14">
                {t("imports.check.line")}
              </TH>
              <TH>{books ? t("imports.check.book") : t("imports.check.person")}</TH>
              <TH>{t("imports.check.outcome")}</TH>
              <TH hideBelow="md">{t("imports.check.notes")}</TH>
              <TH align="right">
                <span className="sr-only">{t("imports.check.actions")}</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((row) => {
              const [name, under] = who(row);
              return (
                <TR key={row.index} className={cn(row.outcome === "EXCLUDED" && "opacity-60")}>
                  <TD hideBelow="sm" className="font-mono text-xs tabular-nums text-gray-400">
                    {row.line}
                  </TD>
                  <TD className="max-w-[16rem]">
                    <p className="break-words font-medium text-gray-900 dark:text-white">{name || "—"}</p>
                    <p className="truncate text-xs tabular-nums text-gray-500 dark:text-gray-400" title={row.book?.file ?? undefined}>
                      {under || "—"}
                    </p>
                    <p className="mt-0.5 font-mono text-[0.6875rem] text-gray-400 sm:hidden">{t("imports.check.lineN", { line: row.line })}</p>
                    {row.messages.length > 0 && (
                      <div className="mt-1.5 md:hidden">
                        <Messages row={row} />
                      </div>
                    )}
                  </TD>
                  <TD className="align-top sm:align-middle">
                    <Tag tone={OUTCOME_TONE[row.outcome]} dot>
                      {outcomeLabel(row)}
                    </Tag>
                    {row.changes.length > 0 && (
                      <p className="mt-1 max-w-[12rem] text-xs text-gray-500 dark:text-gray-400">
                        {row.changes.map((f) => fieldLabel(t, f)).join(", ")}
                      </p>
                    )}
                    {row.book && row.book.copies != null && (row.outcome === "CREATE" || row.changes.includes("COPIES")) && (
                      <p className="mt-1 text-xs tabular-nums text-gray-500 dark:text-gray-400">
                        {t("imports.check.copies", { count: row.book.copies })}
                      </p>
                    )}
                  </TD>
                  <TD hideBelow="md" className="max-w-[22rem]">
                    <Messages row={row} />
                  </TD>
                  <TD align="right" className="align-top sm:align-middle">
                    <div className="flex items-center justify-end gap-0.5">
                      <IconButton icon="edit" label={t("imports.check.edit")} size="sm" onClick={() => setEditing(row)} />
                      <IconButton
                        icon={row.outcome === "EXCLUDED" ? "restore" : "minus"}
                        label={row.outcome === "EXCLUDED" ? t("imports.check.include") : t("imports.check.exclude")}
                        size="sm"
                        loading={toggling === row.index}
                        onClick={() => void toggle(row)}
                      />
                    </div>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </TableWrap>
      {editing && <EditRow job={job} row={editing} onClose={() => setEditing(null)} save={editRow} />}
    </>
  );
};

const EditRow: React.FC<{
  job: ImportJob;
  row: ImportRow;
  onClose: () => void;
  save: (options: { variables: Record<string, unknown> }) => Promise<unknown>;
}> = ({ job, row, onClose, save }) => {
  const { t } = useTranslation();
  const [cells, setCells] = useState(() => job.columns.map((c) => row.cells[c.index] ?? ""));
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const changed = cells
      .map((value, column) => ({ column, value }))
      .filter(({ column, value }) => value.trim() !== (row.cells[column] ?? "").trim());
    if (changed.length === 0) return;
    setError(null);
    try {
      await save({ variables: { id: job.id, index: row.index, cells: changed } });
    } catch (err) {
      setError((err as Error).message);
      throw err;
    }
  };

  return (
    <Modal
      isOpen
      type="form"
      size="lg"
      title={t("imports.edit.title", { line: row.line })}
      confirmText={t("imports.edit.save")}
      cancelText={t("common.cancel", "Cancel")}
      showToast={false}
      onConfirm={submit}
      onCancel={onClose}
    >
      <div className="space-y-4">
        {row.messages.length > 0 && (
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-gray-900/60">
            <Messages row={row} />
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {job.columns.map((column) => (
            <Input
              key={column.index}
              label={
                <span className="flex items-center gap-1.5">
                  <span className="font-mono text-xs text-gray-400">{column.letter}</span>
                  <span className="truncate">{column.heading || t("imports.columns.noHeading")}</span>
                  {column.field && !sameWords(column.heading, fieldLabel(t, column.field)) && (
                    <span className="truncate text-xs font-normal text-gray-500">· {fieldLabel(t, column.field)}</span>
                  )}
                </span>
              }
              value={cells[column.index] ?? ""}
              maxLength={300}
              onChange={(e) => setCells((all) => all.map((v, i) => (i === column.index ? e.target.value : v)))}
            />
          ))}
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400">{t("imports.edit.hint")}</p>
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
};

export default ImportDraft;
