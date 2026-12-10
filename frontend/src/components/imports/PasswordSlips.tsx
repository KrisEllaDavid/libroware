import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@apollo/client";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { assetUrl } from "../../config/api";
import { useInstitution } from "../../context/InstitutionContext";
import { IMPORT_CREDENTIALS, type ImportCredential } from "../../graphql/imports";
import type { Institution } from "../../types";
import { signInAddress } from "../../utils/importFiles";
import { categoryLabel } from "../members/memberFields";
import { Button, EmptyState, ErrorState, Icon, Skeleton } from "../ui";

/*
 * First passwords as slips to cut out and hand to each person: eight to an A4
 * page. Only passwords still unused are printed. The sheet is printed from a
 * layer of its own at the end of <body>; everything else is hidden while the
 * page prints.
 */

const PRINT_ID = "import-slips";
const STYLE_ID = "import-slips-style";

const PRINT_CSS = `
  #${PRINT_ID} { display: none; }
  @media print {
    @page { size: A4 portrait; margin: 8mm; }
    body > *:not(#${PRINT_ID}) { display: none !important; }
    body { padding: 0 !important; }
    #${PRINT_ID} { display: grid !important; grid-template-columns: 1fr 1fr; }
    #${PRINT_ID} .slip { height: 69mm; border: 1px dashed #9ca3af !important; break-inside: avoid; page-break-inside: avoid; }
  }
`;

const Slip: React.FC<{
  slip: ImportCredential;
  institution: Institution | null;
  signInAt: string;
  day: (value: string) => string;
  t: TFunction;
}> = ({ slip, institution, signInAt, day, t }) => {
  const about = [categoryLabel(t, slip.category), slip.unit, slip.level].filter(Boolean).join(" · ");
  return (
    <div className="slip flex flex-col overflow-hidden bg-white p-4 text-gray-900">
      <div className="flex items-center gap-2 border-b border-gray-200 pb-2">
        {institution?.logoUrl && <img src={assetUrl(institution.logoUrl)} alt="" className="h-8 w-8 shrink-0 object-contain" />}
        <p className="min-w-0 flex-1 truncate text-[11px] font-semibold leading-tight">{institution?.name ?? ""}</p>
        <p className="shrink-0 text-[9px] font-semibold uppercase tracking-[0.14em] text-gray-400">Libroware</p>
      </div>
      <p className="mt-2.5 truncate text-[15px] font-bold leading-tight">
        {slip.lastName} {slip.firstName}
      </p>
      {about && <p className="truncate text-[10px] text-gray-500">{about}</p>}
      <dl className="mt-2.5 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 text-[11px]">
        <dt className="text-gray-500">{slip.matricule ? t("imports.slips.matricule") : t("imports.slips.email")}</dt>
        <dd className="truncate font-mono font-semibold">{slip.matricule ?? slip.email}</dd>
        <dt className="text-gray-500">{t("imports.slips.password")}</dt>
        <dd className="font-mono text-[16px] font-bold tracking-wider">{slip.password}</dd>
        <dt className="text-gray-500">{t("imports.slips.signInAt")}</dt>
        <dd className="truncate font-mono">{signInAt}</dd>
      </dl>
      <p className="mt-auto pt-2 text-[9.5px] leading-snug text-gray-500">
        {slip.expiresAt ? t("imports.slips.note", { date: day(slip.expiresAt) }) : t("imports.slips.noteNoDate")}
      </p>
    </div>
  );
};

const PasswordSlips: React.FC<{ jobId: string; onClose: () => void }> = ({ jobId, onClose }) => {
  const { t, i18n } = useTranslation();
  const { institution } = useInstitution();
  const { data, loading, error, refetch } = useQuery<{ importCredentials: ImportCredential[] }>(IMPORT_CREDENTIALS, {
    variables: { id: jobId },
    // Passwords never go into the cache, which is kept in localStorage.
    fetchPolicy: "no-cache",
  });
  const slips = data?.importCredentials ?? [];
  const signInAt = signInAddress();
  const format = new Intl.DateTimeFormat(i18n.language, { dateStyle: "long" });
  const day = (value: string) => format.format(new Date(value));

  useEffect(() => {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = PRINT_CSS;
    document.head.appendChild(style);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    document.body.classList.add("modal-open");
    return () => {
      style.remove();
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("modal-open");
    };
  }, [onClose]);

  // Both layers at the end of <body>: the dialog clear of the tab's animated
  // container (which would hold it under the sticky tabs), the sheet alone
  // when printing.
  return createPortal(
    <>
      <div
        className="fixed inset-0 z-modal flex items-end justify-center bg-gray-900/40 dark:bg-gray-950/70 sm:items-center sm:p-4"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label={t("imports.slips.title")}
      >
        <div
          className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-gray-200 bg-white shadow-2xl animate-toast-drop dark:border-gray-800 dark:bg-gray-900 sm:max-h-[88vh] sm:max-w-3xl sm:rounded-2xl sm:border"
          onClick={(e) => e.stopPropagation()}
        >
          <header className="flex items-center justify-between gap-3 border-b border-gray-200 px-5 py-4 dark:border-gray-800 sm:px-6">
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-semibold tracking-tight text-gray-900 dark:text-white sm:text-lg">
                {t("imports.slips.title")}
              </h2>
              <p className="mt-0.5 truncate text-sm text-gray-500 dark:text-gray-400">
                {data ? t("imports.slips.count", { count: slips.length }) : " "}
              </p>
            </div>
            <Button variant="primary" icon="print" onClick={() => window.print()} disabled={slips.length === 0} className="shrink-0">
              {t("imports.slips.print")}
            </Button>
          </header>

          <div className="flex-1 overflow-y-auto overscroll-contain bg-gray-100 p-4 dark:bg-gray-950/60 sm:p-6">
            {error && !data ? (
              <ErrorState compact title={t("imports.slips.failed")} message={error.message} onRetry={() => refetch()} />
            ) : loading && !data ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Skeleton className="h-52" />
                <Skeleton className="h-52" />
              </div>
            ) : slips.length === 0 ? (
              <EmptyState compact icon="lock" title={t("imports.slips.none")} description={t("imports.slips.noneHint")} />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {slips.map((slip) => (
                  <div key={slip.memberId} className="rounded-lg border border-dashed border-gray-300 shadow-xs">
                    <Slip slip={slip} institution={institution} signInAt={signInAt} day={day} t={t} />
                  </div>
                ))}
              </div>
            )}
          </div>

          <footer className="safe-bottom flex items-center justify-between gap-3 border-t border-gray-200 px-5 py-4 dark:border-gray-800 sm:px-6">
            <p className="flex min-w-0 items-start gap-1.5 text-xs text-gray-500 dark:text-gray-400">
              <Icon name="info" size={13} className="mt-px shrink-0" />
              <span>{t("imports.slips.hint")}</span>
            </p>
            <Button variant="secondary" onClick={onClose} className="shrink-0">
              {t("imports.slips.close")}
            </Button>
          </footer>
        </div>
      </div>

      <div id={PRINT_ID} aria-hidden="true">
        {slips.map((slip) => (
          <Slip key={slip.memberId} slip={slip} institution={institution} signInAt={signInAt} day={day} t={t} />
        ))}
      </div>
    </>,
    document.body,
  );
};

export default PasswordSlips;
