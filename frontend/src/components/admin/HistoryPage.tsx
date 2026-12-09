import React, { useState } from "react";
import { gql, useQuery } from "@apollo/client";
import { useTranslation } from "react-i18next";
import Pagination from "../common/Pagination";
import { isPast } from "../../utils/date";
import { useDay, useKeepPageInRange, usePage, useSearchTerm } from "./paging";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  PageHeader,
  SearchInput,
  Segmented,
  StackedMeta,
  Tag,
  Table,
  TableMessage,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from "../ui";

/*
 * Everything that has gone through the library: every loan, from request to
 * return, and every e-book opened in the app with how far the reader got.
 */

const PAGE_SIZE = 25;

type BorrowStatus = "PENDING_APPROVAL" | "BORROWED" | "OVERDUE" | "RETURNED";
type LoanFilter = "ALL" | "REQUESTS" | "ON_LOAN" | "OVERDUE" | "RETURNED";
type View = "loans" | "reading";

/** A finished loan is the quiet one: the eye goes to what is still out. */
const STATUS_TONE = {
  PENDING_APPROVAL: "warning",
  BORROWED: "brand",
  OVERDUE: "danger",
  RETURNED: "neutral",
} as const;

const FILTER_STATUSES: Record<LoanFilter, BorrowStatus[] | null> = {
  ALL: null,
  REQUESTS: ["PENDING_APPROVAL"],
  ON_LOAN: ["BORROWED", "OVERDUE"],
  OVERDUE: ["OVERDUE"],
  RETURNED: ["RETURNED"],
};

const LOAN_HISTORY = gql`
  query LoanHistory($statuses: [BorrowStatus!], $search: String, $skip: Int, $take: Int) {
    borrows(statuses: $statuses, search: $search, skip: $skip, take: $take) {
      id
      borrowedAt
      dueDate
      returnedAt
      status
      user { id firstName lastName email matricule }
      book { id title authors { name } }
    }
    borrowsCount(statuses: $statuses, search: $search)
  }
`;

const READING_HISTORY = gql`
  query ReadingHistory($search: String, $skip: Int, $take: Int) {
    readingHistory(search: $search, skip: $skip, take: $take) {
      position
      fraction
      startedAt
      updatedAt
      user { id firstName lastName email matricule }
      ebookFile { id format label pageCount book { id title authors { name } } }
    }
    readingHistoryCount(search: $search)
  }
`;

type Person = { id: string; firstName: string; lastName: string; email: string; matricule: string | null };

type Loan = {
  id: string;
  borrowedAt: string;
  dueDate: string;
  returnedAt: string | null;
  status: BorrowStatus;
  user: Person;
  book: { id: string; title: string; authors: { name: string }[] };
};

type Reading = {
  position: string;
  fraction: number;
  startedAt: string;
  updatedAt: string;
  user: Person;
  ebookFile: {
    id: string;
    format: "PDF" | "EPUB";
    label: string | null;
    pageCount: number | null;
    book: { id: string; title: string; authors: { name: string }[] };
  };
};

const fullName = (u: Person) => `${u.firstName} ${u.lastName}`;
const authors = (b: { authors: { name: string }[] }) => b.authors.map((a) => a.name).join(", ");

const viewFromUrl = (): View =>
  new URLSearchParams(window.location.search).get("view") === "reading" ? "reading" : "loans";

/** Which list is open is kept in the address, so a link or a reload lands on it. */
const rememberView = (view: View) => {
  const url = new URL(window.location.href);
  url.searchParams.set("view", view);
  window.history.replaceState(window.history.state, "", url);
};

const HistoryPage: React.FC = () => {
  const { t } = useTranslation();
  const [view, setView] = useState<View>(viewFromUrl);

  const choose = (next: View) => {
    setView(next);
    rememberView(next);
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="history"
        eyebrow={t("history.eyebrow")}
        title={t("history.title")}
        description={t("history.subtitle")}
        actions={
          <Segmented<View>
            value={view}
            onChange={choose}
            options={[
              { value: "loans", label: t("history.loans") },
              { value: "reading", label: t("history.reading") },
            ]}
          />
        }
      />
      {/* Keyed so each list keeps its own search and page. */}
      {view === "loans" ? <LoanHistory key="loans" /> : <ReadingHistory key="reading" />}
    </div>
  );
};

// ── Loans ─────────────────────────────────────────────────────────────────────

const LoanHistory: React.FC = () => {
  const { t } = useTranslation();
  const day = useDay();
  const { search, setSearch, term, clear } = useSearchTerm();
  const [filter, setFilter] = useState<LoanFilter>("ALL");
  const [page, setPage] = usePage([term, filter]);

  const { data, previousData, loading, error, refetch } = useQuery<{ borrows: Loan[]; borrowsCount: number }>(
    LOAN_HISTORY,
    {
      variables: {
        statuses: FILTER_STATUSES[filter],
        search: term || null,
        skip: page * PAGE_SIZE,
        take: PAGE_SIZE,
      },
      fetchPolicy: "cache-and-network",
    },
  );
  const shown = data ?? previousData;
  const loans = shown?.borrows ?? [];
  const total = shown?.borrowsCount ?? 0;
  useKeepPageInRange(shown?.borrowsCount, PAGE_SIZE, page, setPage);

  const statusLabel: Record<BorrowStatus, string> = {
    PENDING_APPROVAL: t("history.requested"),
    BORROWED: t("history.onLoan"),
    OVERDUE: t("history.overdue"),
    RETURNED: t("history.returned"),
  };

  const filters: { value: LoanFilter; label: string }[] = [
    { value: "ALL", label: t("history.all") },
    { value: "REQUESTS", label: t("history.requests") },
    { value: "ON_LOAN", label: t("history.onLoan") },
    { value: "OVERDUE", label: t("history.overdue") },
    { value: "RETURNED", label: t("history.returned") },
  ];

  const table = () => {
    if (error && !shown) {
      return <ErrorState title={t("history.loadFailed")} message={error.message} onRetry={() => refetch()} />;
    }
    if (loading && !shown) {
      return (
        <TableWrap>
          <Table>
            <TBody>
              <TableMessage colSpan={6}>
                <TableSkeleton rows={8} cols={4} />
              </TableMessage>
            </TBody>
          </Table>
        </TableWrap>
      );
    }
    if (loans.length === 0) {
      if (term) {
        return (
          <EmptyState
            icon="search"
            title={t("history.noMatch")}
            description={t("history.noMatchHint", { term })}
            action={
              <Button variant="secondary" icon="close" onClick={clear}>
                {t("history.clearSearch")}
              </Button>
            }
          />
        );
      }
      if (filter !== "ALL") {
        return (
          <EmptyState
            icon="filter"
            title={t("history.noneInFilter")}
            description={t("history.noneInFilterHint")}
            action={
              <Button variant="secondary" onClick={() => setFilter("ALL")}>
                {t("history.showAll")}
              </Button>
            }
          />
        );
      }
      return <EmptyState icon="history" title={t("history.noLoans")} description={t("history.noLoansHint")} />;
    }

    return (
      <>
        <TableWrap>
          <Table>
            <THead>
              <TR className="hover:bg-transparent dark:hover:bg-transparent">
                <TH>{t("history.book")}</TH>
                <TH hideBelow="md">{t("history.member")}</TH>
                <TH hideBelow="lg">{t("history.borrowed")}</TH>
                <TH hideBelow="lg">{t("history.due")}</TH>
                <TH hideBelow="sm">{t("history.returnedOn")}</TH>
                <TH>{t("history.status")}</TH>
              </TR>
            </THead>
            <TBody>
              {loans.map((loan) => {
                const late = loan.status === "OVERDUE" || (loan.status === "BORROWED" && isPast(loan.dueDate));
                const status: BorrowStatus = late ? "OVERDUE" : loan.status;
                return (
                  <TR key={loan.id}>
                    <TD className="max-w-[20rem]">
                      <p className="break-words font-medium text-gray-900 dark:text-white">{loan.book.title}</p>
                      {loan.book.authors.length > 0 && (
                        <p className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">{authors(loan.book)}</p>
                      )}
                      <StackedMeta showBelow="md">{fullName(loan.user)}</StackedMeta>
                      <StackedMeta showBelow="lg" label={t("history.borrowed")}>
                        {day(loan.borrowedAt)}
                      </StackedMeta>
                    </TD>
                    <TD hideBelow="md" className="max-w-[14rem]">
                      <p className="truncate font-medium text-gray-800 dark:text-gray-100">{fullName(loan.user)}</p>
                      <p className="truncate text-xs tabular-nums text-gray-500 dark:text-gray-400">
                        {loan.user.matricule || loan.user.email}
                      </p>
                    </TD>
                    <TD hideBelow="lg" className="whitespace-nowrap text-gray-500 dark:text-gray-400">
                      {day(loan.borrowedAt)}
                    </TD>
                    <TD hideBelow="lg" className="whitespace-nowrap">
                      <span className={late ? "font-medium text-red-600 dark:text-red-400" : "text-gray-500 dark:text-gray-400"}>
                        {day(loan.dueDate)}
                      </span>
                    </TD>
                    <TD hideBelow="sm" className="whitespace-nowrap text-gray-500 dark:text-gray-400">
                      {loan.returnedAt ? (
                        day(loan.returnedAt)
                      ) : (
                        <span className="text-gray-400 dark:text-gray-500">{t("history.notReturned")}</span>
                      )}
                    </TD>
                    <TD>
                      <Tag tone={STATUS_TONE[status]} dot>
                        {statusLabel[status]}
                      </Tag>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
        <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />
      </>
    );
  };

  return (
    <Card>
      <CardHeader
        title={t("history.loans")}
        description={shown ? t("history.loansCount", { count: total }) : undefined}
        actions={
          <SearchInput
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onClear={clear}
            placeholder={t("history.searchLoans")}
            wrapperClassName="sm:w-80"
          />
        }
      />
      {/* Five filters don't fit a phone's width: the row scrolls instead of
          squeezing the labels. */}
      <div className="overflow-x-auto border-b border-gray-200 px-5 py-3 scrollbar-none dark:border-gray-800 sm:px-6">
        <Segmented<LoanFilter> size="sm" value={filter} onChange={setFilter} options={filters} className="whitespace-nowrap" />
      </div>
      {table()}
    </Card>
  );
};

// ── Reading ───────────────────────────────────────────────────────────────────

const ReadingHistory: React.FC = () => {
  const { t, i18n } = useTranslation();
  const day = useDay();
  const when = useDay(true);
  const { search, setSearch, term, clear } = useSearchTerm();
  const [page, setPage] = usePage([term]);
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 });

  const { data, previousData, loading, error, refetch } = useQuery<{
    readingHistory: Reading[];
    readingHistoryCount: number;
  }>(READING_HISTORY, {
    variables: { search: term || null, skip: page * PAGE_SIZE, take: PAGE_SIZE },
    fetchPolicy: "cache-and-network",
  });
  const shown = data ?? previousData;
  const rows = shown?.readingHistory ?? [];
  const total = shown?.readingHistoryCount ?? 0;
  useKeepPageInRange(shown?.readingHistoryCount, PAGE_SIZE, page, setPage);

  const progress = (row: Reading, className = "") => {
    // An EPUB has no pages to name, only how far through.
    return (
      <div className={className}>
        <div className="flex items-baseline justify-between gap-3 text-xs">
          <span className="text-gray-600 dark:text-gray-300">
            {row.ebookFile.format === "EPUB"
              ? "EPUB"
              : t("ebooks.pageOf", { page: row.position, total: row.ebookFile.pageCount ?? "?" })}
          </span>
          <span className="tabular-nums text-gray-500 dark:text-gray-400">{percent.format(row.fraction)}</span>
        </div>
        <div
          className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(row.fraction * 100)}
          aria-label={t("history.progress")}
        >
          <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.round(row.fraction * 100)}%` }} />
        </div>
      </div>
    );
  };

  const table = () => {
    if (error && !shown) {
      return <ErrorState title={t("history.loadFailed")} message={error.message} onRetry={() => refetch()} />;
    }
    if (loading && !shown) {
      return (
        <TableWrap>
          <Table>
            <TBody>
              <TableMessage colSpan={5}>
                <TableSkeleton rows={8} cols={4} />
              </TableMessage>
            </TBody>
          </Table>
        </TableWrap>
      );
    }
    if (rows.length === 0) {
      return term ? (
        <EmptyState
          icon="search"
          title={t("history.noMatch")}
          description={t("history.noMatchHint", { term })}
          action={
            <Button variant="secondary" icon="close" onClick={clear}>
              {t("history.clearSearch")}
            </Button>
          }
        />
      ) : (
        <EmptyState icon="book" title={t("history.noReading")} description={t("history.noReadingHint")} />
      );
    }

    return (
      <>
        <TableWrap>
          <Table>
            <THead>
              <TR className="hover:bg-transparent dark:hover:bg-transparent">
                <TH>{t("history.book")}</TH>
                <TH hideBelow="md">{t("history.reader")}</TH>
                <TH hideBelow="sm">{t("history.progress")}</TH>
                <TH hideBelow="lg">{t("history.started")}</TH>
                <TH>{t("history.lastRead")}</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((row) => {
                const book = row.ebookFile.book;
                return (
                  <TR key={`${row.user.id}:${row.ebookFile.id}`}>
                    <TD className="max-w-[20rem]">
                      <p className="break-words font-medium text-gray-900 dark:text-white">{book.title}</p>
                      <p className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">
                        {[row.ebookFile.label, authors(book)].filter(Boolean).join(" · ")}
                      </p>
                      <StackedMeta showBelow="md">{fullName(row.user)}</StackedMeta>
                      {progress(row, "mt-2 max-w-[14rem] sm:hidden")}
                    </TD>
                    <TD hideBelow="md" className="max-w-[14rem]">
                      <p className="truncate font-medium text-gray-800 dark:text-gray-100">{fullName(row.user)}</p>
                      <p className="truncate text-xs tabular-nums text-gray-500 dark:text-gray-400">
                        {row.user.matricule || row.user.email}
                      </p>
                    </TD>
                    <TD hideBelow="sm" className="w-48 min-w-[10rem]">
                      {progress(row)}
                    </TD>
                    <TD hideBelow="lg" className="whitespace-nowrap text-gray-500 dark:text-gray-400">
                      {day(row.startedAt)}
                    </TD>
                    <TD className="whitespace-nowrap text-gray-500 dark:text-gray-400">{when(row.updatedAt)}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
        <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />
      </>
    );
  };

  return (
    <Card>
      <CardHeader
        title={t("history.reading")}
        description={shown ? t("history.entries", { count: total }) : undefined}
        actions={
          <SearchInput
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onClear={clear}
            placeholder={t("history.searchReading")}
            wrapperClassName="sm:w-80"
          />
        }
      />
      {table()}
    </Card>
  );
};

export default HistoryPage;
