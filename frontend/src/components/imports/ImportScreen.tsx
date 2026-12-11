import React, { useEffect, useState } from "react";
import { useMutation, useQuery } from "@apollo/client";
import { useTranslation } from "react-i18next";
import Modal from "../Modal";
import { useToast } from "../../context/ToastContext";
import { DELETE_IMPORT, IMPORT_JOB, IMPORT_JOBS, type ImportJob } from "../../graphql/imports";
import { Button, EmptyState, ErrorState, Skeleton, Tag } from "../ui";
import ImportDraft from "./ImportDraft";
import ImportOutcome from "./ImportOutcome";
import { STATUS_TONE } from "./importText";

/** How often a running import's progress is read. */
const POLL_MS = 1500;

/**
 * One import: its list being mapped and checked (DRAFT), then its progress
 * and report. Imports are quiet in the live updates (their progress would
 * refetch every open screen), so a running one is polled instead.
 */
const ImportScreen: React.FC<{ id: string; onBack: () => void }> = ({ id, onBack }) => {
  const { t } = useTranslation();
  const { data, loading, error, refetch, startPolling, stopPolling } = useQuery<{ importJob: ImportJob | null }>(IMPORT_JOB, {
    variables: { id },
    fetchPolicy: "cache-and-network",
    notifyOnNetworkStatusChange: false,
  });
  const job = data?.importJob;
  const running = job?.status === "RUNNING";
  const { addToast } = useToast();
  const [discarding, setDiscarding] = useState(false);
  const [deleteImport, { loading: deleting }] = useMutation(DELETE_IMPORT, { refetchQueries: [{ query: IMPORT_JOBS }] });

  useEffect(() => {
    if (!running) return;
    startPolling(POLL_MS);
    return () => stopPolling();
  }, [running, startPolling, stopPolling]);

  const back = (
    <Button variant="ghost" size="sm" icon="arrowLeft" onClick={onBack} className="-ml-2">
      {t("imports.back")}
    </Button>
  );

  if (error && !data) {
    return (
      <div className="space-y-4">
        {back}
        <ErrorState title={t("imports.loadFailed")} message={error.message} onRetry={() => refetch()} />
      </div>
    );
  }
  if (loading && !data) {
    return (
      <div className="space-y-4">
        {back}
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (!job) {
    return (
      <div className="space-y-4">
        {back}
        <EmptyState icon="file" title={t("imports.notFound")} description={t("imports.notFoundHint")} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          {back}
          {job.status === "DRAFT" && (
            <Button variant="ghost" size="sm" icon="trash" onClick={() => setDiscarding(true)} className="-mr-2">
              {t("imports.discard.button")}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1 className="min-w-0 break-words font-display text-xl font-semibold tracking-tight text-gray-900 dark:text-white sm:text-2xl">
            {job.fileName}
          </h1>
          <Tag tone={STATUS_TONE[job.status]} dot>
            {t(`imports.status.${job.status}`)}
          </Tag>
        </div>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {job.status === "DRAFT" ? t("imports.draftIntro", { count: job.rowCount }) : t("imports.rowsInList", { count: job.total })}
        </p>
      </div>
      {job.status === "DRAFT" ? (
        // Another sheet, heading row or list starts the draft afresh.
        <ImportDraft key={`${job.sheet}:${job.headerRow}:${job.archive?.list ?? ""}:${job.rowCount}`} job={job} />
      ) : (
        <ImportOutcome job={job} onDeleted={onBack} />
      )}
      <Modal
        isOpen={discarding}
        type="delete"
        title={t("imports.discard.title")}
        message={t("imports.discard.text")}
        confirmText={t("imports.discard.confirm")}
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
          onBack();
        }}
        onCancel={() => setDiscarding(false)}
      />
    </div>
  );
};

export default ImportScreen;
