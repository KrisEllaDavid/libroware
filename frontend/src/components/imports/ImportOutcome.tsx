import React, { useState } from "react";
import { useMutation, useQuery } from "@apollo/client";
import { useTranslation } from "react-i18next";
import Modal from "../Modal";
import Pagination from "../common/Pagination";
import { useInstitution } from "../../context/InstitutionContext";
import { useToast } from "../../context/ToastContext";
import { downloadImportFile } from "../../utils/importFiles";
import { usePage, useDay } from "../admin/paging";
import {
  DELETE_IMPORT,
  FORGET_IMPORT_CREDENTIALS,
  IMPORT_JOBS,
  IMPORT_REPORT,
  START_IMPORT,
  type ImportJob,
  type ImportReportRow,
  type ImportResult,
} from "../../graphql/imports";
import {
  Alert,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  StatCard,
  Table,
  TableSkeleton,
  TableWrap,
  Tag,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Segmented,
  cn,
} from "../ui";
import PasswordSlips from "./PasswordSlips";
import { fileLanguage, messageText, RESULT_TONE } from "./importText";

const PAGE_SIZE = 25;
type Filter = "ALL" | "CREATED" | "UPDATED" | "FAILED";

/** A running import's progress, then what it did. */
const ImportOutcome: React.FC<{ job: ImportJob; onDeleted: () => void }> = ({ job, onDeleted }) => {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const day = useDay(true);
  const lang = fileLanguage(i18n.language);
  const members = job.kind === "MEMBERS";
  const rollover = members && !!job.options?.rollover;

  const [startImport, { loading: resuming }] = useMutation(START_IMPORT);
  const [confirmingResume, setConfirmingResume] = useState(false);
  const resume = async (confirmRollover: boolean) => {
    try {
      await startImport({ variables: { id: job.id, confirmRollover } });
    } catch (err) {
      addToast((err as Error).message, "error");
      throw err;
    }
  };

  const [deleteImport, { loading: deleting }] = useMutation(DELETE_IMPORT, { refetchQueries: [{ query: IMPORT_JOBS }] });
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const download = async (what: "report" | "credentials", format: "xlsx" | "csv") => {
    try {
      await downloadImportFile(job.id, what, format, lang);
    } catch (err) {
      addToast((err as Error).message, "error");
    }
  };

  if (job.status === "RUNNING") {
    const fraction = job.total ? job.processed / job.total : 0;
    return (
      <Card>
        <div className="space-y-4 px-5 py-6 sm:px-6">
          <div className="flex items-baseline justify-between gap-3">
            <p className="font-medium text-gray-900 dark:text-white">{t("imports.running.title")}</p>
            <p className="text-sm tabular-nums text-gray-500 dark:text-gray-400">
              {t("imports.running.progress", { done: job.processed, total: job.total })}
            </p>
          </div>
          <div
            className="h-2.5 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={job.total}
            aria-valuenow={job.processed}
          >
            <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-500" style={{ width: `${Math.max(3, fraction * 100)}%` }} />
          </div>
          <p className="text-sm text-gray-500 dark:text-gray-400">{t("imports.running.hint")}</p>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {job.status === "FAILED" ? (
        <Alert
          tone="danger"
          title={t("imports.failed.title", { done: job.processed, total: job.total })}
          action={
            <Button
              size="sm"
              icon="refresh"
              loading={resuming}
              onClick={() => (rollover ? setConfirmingResume(true) : void resume(false).catch(() => {}))}
            >
              {t("imports.failed.resume")}
            </Button>
          }
        >
          {job.error}
        </Alert>
      ) : (
        <Alert tone="success" title={t("imports.done.title")}>
          {t("imports.done.when", { when: day(job.finishedAt) })}
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label={t("imports.done.created")} value={job.created} icon={members ? "userPlus" : "plus"} tone="brand" />
        <StatCard label={t("imports.done.updated")} value={job.updated} icon="refresh" tone="info" />
        <StatCard label={t("imports.done.skipped")} value={job.skipped} icon="check" tone="neutral" />
        <StatCard label={t("imports.done.failed")} value={job.failed} icon="alert" tone={job.failed ? "danger" : "neutral"} />
      </div>
      {rollover && job.status === "DONE" && (
        <Alert tone="info" title={t("imports.done.deactivated", { count: job.deactivated })}>
          {t("imports.done.deactivatedHint")}
        </Alert>
      )}

      {members && (job.hasCredentials || job.created > 0) && <FirstPasswords job={job} onDownload={(format) => download("credentials", format)} />}

      <Report job={job} onDownload={(format) => download("report", format)} />

      <div className="flex justify-end">
        <Button variant="ghost" icon="trash" onClick={() => setConfirmingDelete(true)} className="text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30">
          {t("imports.delete.button")}
        </Button>
      </div>

      <Modal
        isOpen={confirmingResume}
        type="warning"
        title={t("imports.rollover.resumeTitle")}
        message={t("imports.rollover.resumeText")}
        confirmText={t("imports.failed.resume")}
        cancelText={t("common.cancel", "Cancel")}
        showToast={false}
        confirmDisabled={resuming}
        onConfirm={() => resume(true)}
        onCancel={() => setConfirmingResume(false)}
      />
      <Modal
        isOpen={confirmingDelete}
        type="delete"
        title={t("imports.delete.title")}
        message={t("imports.delete.text")}
        confirmText={t("imports.delete.confirm")}
        cancelText={t("common.cancel", "Cancel")}
        showToast={false}
        confirmDisabled={deleting}
        onConfirm={async () => {
          try {
            await deleteImport({ variables: { id: job.id } });
          } catch (err) {
            addToast((err as Error).message, "error");
            throw err;
          }
          addToast(t("imports.delete.done"), "success");
          onDeleted();
        }}
        onCancel={() => setConfirmingDelete(false)}
      />
    </div>
  );
};

// ── First passwords ──────────────────────────────────────────────────────────

const FirstPasswords: React.FC<{ job: ImportJob; onDownload: (format: "xlsx" | "csv") => void }> = ({ job, onDownload }) => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { institution } = useInstitution();
  const [printing, setPrinting] = useState(false);
  const [confirmingForget, setConfirmingForget] = useState(false);
  const [forget, { loading: forgetting }] = useMutation(FORGET_IMPORT_CREDENTIALS);

  return (
    <Card>
      <CardHeader
        title={t("imports.passwords.title")}
        description={
          job.hasCredentials
            ? t("imports.passwords.hint", { count: (institution?.initialPasswordDays ?? 30) + 1 })
            : t("imports.passwords.forgotten")
        }
      />
      {job.hasCredentials && (
        <div className="flex flex-col gap-2 px-5 pb-5 sm:flex-row sm:flex-wrap sm:items-center sm:px-6 sm:pb-6">
          <Button variant="primary" icon="print" onClick={() => setPrinting(true)}>
            {t("imports.passwords.print")}
          </Button>
          <Button variant="secondary" icon="download" onClick={() => onDownload("xlsx")}>
            {t("imports.download.xlsx")}
          </Button>
          <Button variant="secondary" icon="download" onClick={() => onDownload("csv")}>
            {t("imports.download.csv")}
          </Button>
          <Button variant="ghost" icon="eyeOff" onClick={() => setConfirmingForget(true)} className="sm:ml-auto">
            {t("imports.passwords.forget")}
          </Button>
        </div>
      )}
      {printing && <PasswordSlips jobId={job.id} onClose={() => setPrinting(false)} />}
      <Modal
        isOpen={confirmingForget}
        type="warning"
        title={t("imports.passwords.forgetTitle")}
        message={t("imports.passwords.forgetText")}
        confirmText={t("imports.passwords.forget")}
        cancelText={t("common.cancel", "Cancel")}
        showToast={false}
        confirmDisabled={forgetting}
        onConfirm={async () => {
          try {
            await forget({ variables: { id: job.id } });
          } catch (err) {
            addToast((err as Error).message, "error");
            throw err;
          }
        }}
        onCancel={() => setConfirmingForget(false)}
      />
    </Card>
  );
};

// ── Report ───────────────────────────────────────────────────────────────────

const Report: React.FC<{ job: ImportJob; onDownload: (format: "xlsx" | "csv") => void }> = ({ job, onDownload }) => {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<Filter>("ALL");
  const [page, setPage] = usePage([filter]);
  const { data, previousData, loading, error, refetch } = useQuery<{ importReport: ImportReportRow[] }>(IMPORT_REPORT, {
    variables: { id: job.id, result: filter === "ALL" ? null : filter, skip: page * PAGE_SIZE, take: PAGE_SIZE },
    // Not kept in the (persisted) cache: read while the import is open.
    fetchPolicy: "no-cache",
  });
  const rows = (data ?? previousData)?.importReport;
  const totals: Record<Filter, number> = { ALL: job.processed, CREATED: job.created, UPDATED: job.updated, FAILED: job.failed };
  // A column of reasons only when some row on the page has one.
  const withDetails = !!rows?.some((r) => r.code);
  const books = job.kind !== "MEMBERS";
  /** The line under a row's name: who they are, or which book (and for e-books, which file). */
  const under = (row: ImportReportRow) =>
    (job.kind === "EBOOKS"
      ? [row.isbn, row.file?.slice(row.file.lastIndexOf("/") + 1)]
      : books
        ? [row.isbn, row.authors]
        : [row.matricule, row.email]
    )
      .filter(Boolean)
      .join(" · ") || "—";

  return (
    <Card>
      <CardHeader
        title={t("imports.report.title")}
        actions={
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" icon="download" onClick={() => onDownload("xlsx")}>
              {t("imports.download.xlsx")}
            </Button>
            <Button size="sm" variant="secondary" icon="download" onClick={() => onDownload("csv")}>
              {t("imports.download.csv")}
            </Button>
          </div>
        }
      />
      <div className="overflow-x-auto border-b border-gray-200 px-5 py-3 scrollbar-none dark:border-gray-800 sm:px-6">
        <Segmented<Filter>
          size="sm"
          value={filter}
          onChange={setFilter}
          className="whitespace-nowrap"
          options={(["ALL", "CREATED", "UPDATED", "FAILED"] as Filter[]).map((value) => ({
            value,
            label: t(`imports.report.filter.${value}`, { count: totals[value] }),
          }))}
        />
      </div>
      {error && !rows ? (
        <ErrorState compact title={t("imports.report.failed")} message={error.message} onRetry={() => refetch()} />
      ) : !rows ? (
        <TableSkeleton rows={4} cols={3} />
      ) : rows.length === 0 ? (
        <EmptyState compact icon="check" title={t("imports.report.none")} />
      ) : (
        <div className={cn("transition-opacity", loading && "opacity-60")}>
          <TableWrap>
            <Table>
              <THead>
                <TR className="hover:bg-transparent dark:hover:bg-transparent">
                  <TH hideBelow="sm" className="w-14">
                    {t("imports.check.line")}
                  </TH>
                  <TH>{books ? t("imports.check.book") : t("imports.check.person")}</TH>
                  <TH>{t("imports.report.result")}</TH>
                  {withDetails && <TH hideBelow="md">{t("imports.report.details")}</TH>}
                </TR>
              </THead>
              <TBody>
                {rows.map((row) => {
                  const details = row.code ? messageText(t, row) : "";
                  return (
                    <TR key={row.index}>
                      <TD hideBelow="sm" className="font-mono text-xs tabular-nums text-gray-400">
                        {row.line}
                      </TD>
                      <TD className="max-w-[16rem]">
                        <p className="break-words font-medium text-gray-900 dark:text-white">{row.name || "—"}</p>
                        <p className="truncate text-xs tabular-nums text-gray-500 dark:text-gray-400" title={row.file ?? undefined}>
                          {under(row)}
                        </p>
                        <p className="mt-0.5 font-mono text-[0.6875rem] text-gray-400 sm:hidden">{t("imports.check.lineN", { line: row.line })}</p>
                        {details && <p className="mt-1 text-xs text-red-600 dark:text-red-400 md:hidden">{details}</p>}
                      </TD>
                      <TD>
                        <Tag tone={RESULT_TONE[row.result as ImportResult]} dot>
                          {t(`imports.result.${row.result}`)}
                        </Tag>
                      </TD>
                      {withDetails && (
                        <TD hideBelow="md" className="max-w-[24rem] text-xs text-gray-600 dark:text-gray-300">
                          {details}
                        </TD>
                      )}
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </TableWrap>
          <Pagination page={page} pageSize={PAGE_SIZE} total={totals[filter]} onPage={setPage} />
        </div>
      )}
    </Card>
  );
};

export default ImportOutcome;
