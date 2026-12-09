import React, { useState } from "react";
import { gql, useMutation, useQuery } from "@apollo/client";
import { useTranslation } from "react-i18next";
import Modal from "../Modal";
import Pagination from "../common/Pagination";
import { categoryLabel } from "../members/memberFields";
import { SEARCH_MEMBERS, GET_BOOKS } from "../../graphql/queries";
import { CREATE_BORROW, APPROVE_BORROW, REJECT_BORROW } from "../../graphql/mutations";
import { useToast } from "../../context/ToastContext";
import { useInstitution } from "../../context/InstitutionContext";
import { daysPast, isPast } from "../../utils/date";
import type { LoanRule, MemberCategory } from "../../types";
import { useDay, useKeepPageInRange, usePage, useSearchTerm } from "./paging";
import {
  Alert,
  Avatar,
  BookCover,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Icon,
  PageHeader,
  SearchInput,
  Segmented,
  Skeleton,
  Tag,
  Table,
  TableMessage,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  TH,
  THead,
  Textarea,
  TR,
  RowActions,
  StackedMeta,
  cn,
} from "../ui";

/*
 * The circulation desk: members' requests waiting for a decision, and every
 * book out on loan. Members ask from the catalogue; their request holds a copy
 * until a librarian or an administrator approves or declines it here.
 */

const REQUESTS_PAGE = 10;
const LOANS_PAGE = 25;

const REQUESTS = gql`
  query CirculationRequests($skip: Int, $take: Int) {
    borrows(status: PENDING_APPROVAL, order: OLDEST, skip: $skip, take: $take) {
      id
      borrowedAt
      dueDate
      note
      user { id firstName lastName email matricule category }
      book { id title authors { name } coverImage }
    }
    borrowsCount(status: PENDING_APPROVAL)
  }
`;

const LOANS = gql`
  query CirculationLoans($skip: Int, $take: Int, $search: String) {
    borrows(statuses: [BORROWED, OVERDUE], search: $search, order: DUE, skip: $skip, take: $take) {
      id
      borrowedAt
      dueDate
      status
      renewals
      user { id firstName lastName email matricule category loanRule { category loanDays maxRenewals } }
      book { id title authors { name } }
    }
    borrowsCount(statuses: [BORROWED, OVERDUE], search: $search)
    overdue: borrowsCount(status: OVERDUE)
  }
`;

const UPDATE_BORROW = gql`
  mutation UpdateBorrow($id: ID!, $input: BorrowUpdateInput!) {
    updateBorrow(id: $id, input: $input) { id status dueDate renewals }
  }
`;

const RETURN_BOOK = gql`
  mutation ReturnBook($id: ID!) {
    returnBook(id: $id) { id status returnedAt }
  }
`;

const EXTEND_GRACE_DAYS = [3, 7, 14];
const CHECKOUT_DAYS = [7, 14, 21, 30];

type Request = {
  id: string;
  borrowedAt: string;
  dueDate: string;
  note: string | null;
  user: { id: string; firstName: string; lastName: string; email: string; matricule: string | null; category: MemberCategory };
  book: { id: string; title: string; authors: { name: string }[]; coverImage: string | null };
};

type Loan = {
  id: string;
  borrowedAt: string;
  dueDate: string;
  status: "BORROWED" | "OVERDUE";
  renewals: number;
  user: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    matricule: string | null;
    category: MemberCategory;
    loanRule: { loanDays: number; maxRenewals: number } | null;
  };
  book: { id: string; title: string; authors: { name: string }[] };
};

type CheckoutMember = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  matricule?: string | null;
  profilePicture?: string | null;
  overdueBorrowCount: number;
  outstandingFines: number;
  category: MemberCategory;
  heldLoanCount: number;
  loanRule: LoanRule;
};

type LendableBook = { id: string; title: string; available: number; format?: string };

const fullName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`;
const authors = (b: { authors: { name: string }[] }) => b.authors.map((a) => a.name).join(", ");

/** A few lengths to pick from, with the member's own loan period among them. */
const withPeriod = (period: number | undefined, choices: number[]) =>
  Array.from(new Set(period ? [period, ...choices] : choices)).sort((a, b) => a - b);

/** The due date an extension gives: counted from today when the loan is already late. */
const extendedDue = (dueDate: string, days: number) => {
  const base = isPast(dueDate) ? new Date() : new Date(dueDate);
  base.setDate(base.getDate() + days);
  return base.toISOString();
};

const fieldLabel = "mb-1.5 text-[0.8125rem] font-medium text-gray-700 dark:text-gray-300";

// ── Requests ──────────────────────────────────────────────────────────────────

const RequestQueue: React.FC<{ onDecided: () => void }> = ({ onDecided }) => {
  const { t } = useTranslation();
  const day = useDay();
  const { addToast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [declining, setDeclining] = useState<Request | null>(null);
  const [reason, setReason] = useState("");

  const [page, setPage] = usePage([]);
  const { data, previousData, loading, error, refetch } = useQuery<{ borrows: Request[]; borrowsCount: number }>(REQUESTS, {
    variables: { skip: page * REQUESTS_PAGE, take: REQUESTS_PAGE },
    fetchPolicy: "cache-and-network",
  });
  const shown = data ?? previousData;
  const requests = shown?.borrows ?? [];
  const count = shown?.borrowsCount ?? 0;
  useKeepPageInRange(shown?.borrowsCount, REQUESTS_PAGE, page, setPage);

  const [approveBorrow] = useMutation(APPROVE_BORROW);
  const [rejectBorrow, { loading: rejecting }] = useMutation(REJECT_BORROW);

  const refresh = () => {
    refetch();
    onDecided();
  };

  const approve = async (req: Request) => {
    setBusy(req.id);
    try {
      await approveBorrow({ variables: { id: req.id } });
      addToast(t("circulation.lentTo", { title: req.book.title, name: fullName(req.user) }), "success");
      refresh();
    } catch (e) {
      addToast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const decline = async () => {
    if (!declining) return;
    try {
      await rejectBorrow({ variables: { id: declining.id, reason: reason.trim() || undefined } });
    } catch (e) {
      addToast((e as Error).message, "error");
      throw e;
    }
    addToast(t("circulation.declined"), "info");
    setReason("");
    refresh();
  };

  const body = () => {
    if (error && !shown) {
      return <ErrorState message={error.message} onRetry={() => refetch()} className="m-5" />;
    }
    if (loading && !shown) {
      return (
        <div className="space-y-3 p-5 sm:p-6">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      );
    }
    if (count === 0) {
      // Says where requests come from, so an empty queue doesn't read as a
      // missing feature.
      return (
        <div className="flex items-start gap-3 px-5 py-5 sm:px-6">
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400">
            <Icon name="inbox" size={16} />
          </span>
          <p className="max-w-prose text-sm leading-relaxed text-gray-500 dark:text-gray-400">
            {t("circulation.noRequestsHint")}
          </p>
        </div>
      );
    }
    return (
      <>
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {requests.map((req) => (
            <li key={req.id} className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:px-6">
              <div className="flex min-w-0 flex-1 gap-4">
                <div className="h-16 w-12 shrink-0 overflow-hidden rounded-md shadow-xs">
                  <BookCover title={req.book.title} src={req.book.coverImage} size="sm" rounded="rounded-md" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold text-gray-900 dark:text-white">{req.book.title}</p>
                  {req.book.authors.length > 0 && (
                    <p className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">{authors(req.book)}</p>
                  )}
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
                    <span className="font-medium text-gray-700 dark:text-gray-300">{fullName(req.user)}</span>
                    {req.user.matricule && <span className="tabular-nums">· {req.user.matricule}</span>}
                    <Tag size="sm" tone="neutral">{categoryLabel(t, req.user.category)}</Tag>
                  </p>
                  <p className="mt-0.5 text-xs text-gray-400 dark:text-gray-500">
                    {t("circulation.requested", { date: day(req.borrowedAt), due: day(req.dueDate) })}
                  </p>
                  {req.note && (
                    /* The member's own words, set apart by a rule rather than
                       italics so a long note stays readable. */
                    <p className="mt-2 line-clamp-3 border-l-2 border-gray-200 pl-2.5 text-xs leading-relaxed text-gray-500 dark:border-gray-700 dark:text-gray-400">
                      {req.note}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 gap-2 sm:self-center">
                <Button
                  variant="primary"
                  size="sm"
                  icon="check"
                  loading={busy === req.id}
                  disabled={busy !== null}
                  onClick={() => approve(req)}
                >
                  {t("circulation.approve")}
                </Button>
                <Button
                  size="sm"
                  icon="close"
                  disabled={busy !== null}
                  onClick={() => {
                    setDeclining(req);
                    setReason("");
                  }}
                  className="text-red-600 hover:border-red-300 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/30"
                >
                  {t("circulation.decline")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
        <Pagination page={page} pageSize={REQUESTS_PAGE} total={count} onPage={setPage} />
      </>
    );
  };

  return (
    <>
      {/*
        Work waiting for staff, so it leads the page; the amber edge marks it
        as the thing to handle first, and only while something is waiting.
      */}
      <Card className={cn("overflow-hidden", count > 0 && "border-l-4 border-l-amber-500")}>
        <CardHeader
          title={t("circulation.requestsTitle")}
          description={count > 0 ? t("circulation.waiting", { count }) : t("circulation.noRequests")}
        />
        {body()}
      </Card>

      <Modal
        isOpen={!!declining}
        title={t("circulation.declineTitle")}
        confirmText={rejecting ? t("circulation.declining") : t("circulation.decline")}
        cancelText={t("circulation.cancel")}
        onConfirm={decline}
        onCancel={() => {
          setDeclining(null);
          setReason("");
        }}
        confirmDisabled={rejecting}
        type="warning"
        showToast={false}
      >
        {declining && (
          <div className="space-y-4">
            <p className="text-sm text-gray-600 dark:text-gray-300">
              {t("circulation.declineBody", { name: fullName(declining.user), title: declining.book.title })}
            </p>
            <Textarea
              label={t("circulation.reason")}
              hint={t("circulation.reasonHint")}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              placeholder={t("circulation.reasonPlaceholder")}
            />
          </div>
        )}
      </Modal>
    </>
  );
};

// ── Loans ─────────────────────────────────────────────────────────────────────

const Circulation: React.FC = () => {
  const { t } = useTranslation();
  const day = useDay();
  const { addToast } = useToast();
  const { search, setSearch, term, clear } = useSearchTerm();

  const [returning, setReturning] = useState<Loan | null>(null);
  const [extending, setExtending] = useState<Loan | null>(null);
  const [extendDays, setExtendDays] = useState(EXTEND_GRACE_DAYS[0]);
  const [checkingOut, setCheckingOut] = useState(false);

  const [page, setPage] = usePage([term]);
  const { data, previousData, loading, error, refetch } = useQuery<{
    borrows: Loan[];
    borrowsCount: number;
    overdue: number;
  }>(LOANS, {
    variables: { skip: page * LOANS_PAGE, take: LOANS_PAGE, search: term || null },
    fetchPolicy: "cache-and-network",
  });
  const shown = data ?? previousData;
  const loans = shown?.borrows ?? [];
  const count = shown?.borrowsCount ?? 0;
  const overdue = shown?.overdue ?? 0;
  useKeepPageInRange(shown?.borrowsCount, LOANS_PAGE, page, setPage);

  const [returnBook, { loading: returnLoading }] = useMutation(RETURN_BOOK);
  const [updateBorrow, { loading: extendLoading }] = useMutation(UPDATE_BORROW);

  const confirmReturn = async () => {
    if (!returning) return;
    try {
      await returnBook({ variables: { id: returning.id } });
    } catch (e) {
      addToast((e as Error).message, "error");
      throw e;
    }
    addToast(t("circulation.returned", { title: returning.book.title }), "success");
    refetch();
  };

  const openExtend = (loan: Loan) => {
    setExtending(loan);
    // A full loan period by default, as a renewal would give.
    setExtendDays(loan.user.loanRule?.loanDays ?? EXTEND_GRACE_DAYS[0]);
  };

  const confirmExtend = async () => {
    if (!extending) return;
    const due = extendedDue(extending.dueDate, extendDays);
    try {
      await updateBorrow({ variables: { id: extending.id, input: { dueDate: due } } });
    } catch (e) {
      addToast(t("circulation.extendFailed", { message: (e as Error).message }), "error");
      throw e;
    }
    addToast(t("circulation.extended", { date: day(due) }), "success");
    refetch();
  };

  const table = () => {
    if (error && !shown) {
      return <ErrorState title={t("circulation.loadFailed")} message={error.message} onRetry={() => refetch()} />;
    }
    if (loading && !shown) {
      return (
        <TableWrap>
          <Table>
            <TBody>
              <TableMessage colSpan={6}>
                <TableSkeleton rows={6} cols={4} />
              </TableMessage>
            </TBody>
          </Table>
        </TableWrap>
      );
    }
    if (loans.length === 0) {
      return term ? (
        <EmptyState
          icon="search"
          title={t("circulation.noMatch")}
          description={t("circulation.noMatchHint", { term })}
          action={
            <Button variant="secondary" icon="close" onClick={clear}>
              {t("circulation.clearSearch")}
            </Button>
          }
        />
      ) : (
        <EmptyState
          icon="checkCircle"
          title={t("circulation.nothingOut")}
          description={t("circulation.nothingOutHint")}
          action={
            <Button variant="primary" icon="arrowRight" onClick={() => setCheckingOut(true)}>
              {t("circulation.checkOut")}
            </Button>
          }
        />
      );
    }

    return (
      <>
        <TableWrap>
          <Table>
            <THead>
              <TR className="hover:bg-transparent dark:hover:bg-transparent">
                <TH>{t("circulation.book")}</TH>
                <TH hideBelow="md">{t("circulation.member")}</TH>
                <TH hideBelow="lg">{t("circulation.borrowed")}</TH>
                <TH hideBelow="sm">{t("circulation.due")}</TH>
                <TH hideBelow="sm">{t("circulation.status")}</TH>
                <TH align="right">
                  <span className="sr-only">{t("circulation.actions")}</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {loans.map((loan) => {
                const late = loan.status === "OVERDUE" || isPast(loan.dueDate);
                const lateBy = daysPast(loan.dueDate);
                return (
                  <TR key={loan.id}>
                    <TD className="max-w-[20rem]">
                      <p className="break-words font-medium text-gray-900 dark:text-white">{loan.book.title}</p>
                      {loan.book.authors.length > 0 && (
                        <p className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">{authors(loan.book)}</p>
                      )}
                      <StackedMeta showBelow="md">{fullName(loan.user)}</StackedMeta>
                      <StackedMeta showBelow="sm" label={t("circulation.due")}>
                        {day(loan.dueDate)}
                        {late && lateBy > 0 && ` · ${t("circulation.late", { count: lateBy })}`}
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

                    <TD hideBelow="sm" className="whitespace-nowrap">
                      <span className={late ? "font-medium text-red-600 dark:text-red-400" : "text-gray-600 dark:text-gray-300"}>
                        {day(loan.dueDate)}
                      </span>
                      {late && lateBy > 0 && (
                        <p className="mt-0.5 text-2xs text-red-500">{t("circulation.late", { count: lateBy })}</p>
                      )}
                      {loan.renewals > 0 && (
                        <p className="mt-0.5 text-2xs text-gray-400 dark:text-gray-500">
                          {t("circulation.renewed", { count: loan.renewals })}
                        </p>
                      )}
                    </TD>

                    <TD hideBelow="sm">
                      <Tag tone={late ? "danger" : "brand"} dot>
                        {late ? t("circulation.statusOverdue") : t("circulation.statusOnLoan")}
                      </Tag>
                    </TD>

                    <TD align="right">
                      {/* Stacked on a phone, Return on top, so both fit beside
                          the title instead of off the edge of the card. */}
                      <RowActions className="flex-col-reverse gap-2 sm:flex-row">
                        <Button size="sm" icon="calendar" onClick={() => openExtend(loan)} className="w-full sm:w-auto">
                          {t("circulation.extend")}
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          icon="check"
                          onClick={() => setReturning(loan)}
                          className="w-full sm:w-auto"
                        >
                          {t("circulation.return")}
                        </Button>
                      </RowActions>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
        <Pagination page={page} pageSize={LOANS_PAGE} total={count} onPage={setPage} />
      </>
    );
  };

  const loansSummary = () => {
    if (!shown) return undefined;
    const onLoan = t("circulation.onLoan", { count });
    return overdue > 0 ? `${onLoan} · ${t("circulation.overdueCount", { count: overdue })}` : onLoan;
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="inbox"
        eyebrow={t("circulation.eyebrow")}
        title={t("circulation.title")}
        description={t("circulation.subtitle")}
        actions={
          <Button variant="primary" icon="arrowRight" onClick={() => setCheckingOut(true)}>
            {t("circulation.checkOut")}
          </Button>
        }
      />

      <RequestQueue onDecided={() => refetch()} />

      <Card>
        <CardHeader
          title={t("circulation.loansTitle")}
          description={loansSummary()}
          actions={
            <SearchInput
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onClear={clear}
              placeholder={t("circulation.search")}
              wrapperClassName="sm:w-80"
            />
          }
        />
        {table()}
      </Card>

      <Modal
        isOpen={!!returning}
        title={t("circulation.returnTitle")}
        message={returning ? t("circulation.returnBody", { title: returning.book.title, name: fullName(returning.user) }) : undefined}
        confirmText={returnLoading ? t("circulation.saving") : t("circulation.markReturned")}
        cancelText={t("circulation.cancel")}
        onConfirm={confirmReturn}
        onCancel={() => setReturning(null)}
        confirmDisabled={returnLoading}
        type="confirm"
        showToast={false}
      />

      <Modal
        isOpen={!!extending}
        title={t("circulation.extendTitle")}
        confirmText={extendLoading ? t("circulation.saving") : t("circulation.extend")}
        cancelText={t("circulation.cancel")}
        onConfirm={confirmExtend}
        onCancel={() => setExtending(null)}
        confirmDisabled={extendLoading}
        type="form"
        showToast={false}
      >
        {extending && (
          <div className="space-y-4">
            <p className="text-sm text-gray-600 dark:text-gray-300">
              {t("circulation.extendBody", { title: extending.book.title, name: fullName(extending.user), date: day(extending.dueDate) })}
              {isPast(extending.dueDate) && daysPast(extending.dueDate) > 0 && (
                <span className="text-red-600 dark:text-red-400"> {t("circulation.late", { count: daysPast(extending.dueDate) })}.</span>
              )}
            </p>
            <div>
              <p className={fieldLabel}>{t("circulation.extendBy")}</p>
              <Segmented
                value={String(extendDays)}
                onChange={(v) => setExtendDays(Number(v))}
                options={withPeriod(extending.user.loanRule?.loanDays, EXTEND_GRACE_DAYS).map((d) => ({
                  value: String(d),
                  label: t("circulation.plusDays", { count: d }),
                }))}
              />
            </div>
            <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
              {extending.renewals === 0
                ? t("circulation.notRenewed")
                : t("circulation.renewedSoFar", { count: extending.renewals })}{" "}
              {t("circulation.countsAsRenewal")}
              {extending.user.loanRule && ` ${t("circulation.selfRenewals", { count: extending.user.loanRule.maxRenewals })}`}
            </p>
            <p className="rounded-lg bg-gray-50 px-3 py-2.5 text-xs text-gray-600 dark:bg-gray-800/60 dark:text-gray-300">
              {t("circulation.newDue", { date: day(extendedDue(extending.dueDate, extendDays)) })}
            </p>
          </div>
        )}
      </Modal>

      {checkingOut && (
        <CheckoutModal
          onClose={() => setCheckingOut(false)}
          onDone={() => refetch()}
        />
      )}
    </div>
  );
};

// ── Desk checkout ─────────────────────────────────────────────────────────────

/** Lends a book at the desk: no request, the loan starts now. */
const CheckoutModal: React.FC<{ onClose: () => void; onDone: () => void }> = ({ onClose, onDone }) => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { finesEnabled, formatMoney } = useInstitution();
  const [memberSearch, setMemberSearch] = useState("");
  const [member, setMember] = useState<CheckoutMember | null>(null);
  const [bookSearch, setBookSearch] = useState("");
  const [book, setBook] = useState<LendableBook | null>(null);
  const [days, setDays] = useState(14);

  const rule = member?.loanRule;
  const owed = finesEnabled ? member?.outstandingFines ?? 0 : 0;
  // Nobody may hold more books than their category allows, the desk included.
  const atLimit = member && rule ? member.heldLoanCount >= rule.maxLoans : false;

  const chooseMember = (next: CheckoutMember | null) => {
    setMember(next);
    if (next?.loanRule) setDays(next.loanRule.loanDays);
  };

  const { data: memberResults } = useQuery<{ users: CheckoutMember[] }>(SEARCH_MEMBERS, {
    variables: { search: memberSearch, take: 8 },
    skip: memberSearch.trim().length < 2,
    fetchPolicy: "network-only",
  });
  const { data: bookResults } = useQuery<{ books: LendableBook[] }>(GET_BOOKS, {
    variables: { searchTitle: bookSearch, take: 8 },
    skip: bookSearch.trim().length < 2,
    fetchPolicy: "network-only",
  });
  // An e-book only has no copies to hand over: it is read in the app.
  const lendable = (bookResults?.books ?? []).filter((b) => b.format !== "DIGITAL");
  const members = memberResults?.users ?? [];

  const [createBorrow, { loading }] = useMutation(CREATE_BORROW);

  const confirm = async () => {
    if (!member || !book) return;
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + days);
    try {
      await createBorrow({
        variables: { input: { userId: member.id, bookId: book.id, dueDate: dueDate.toISOString() } },
      });
    } catch (e) {
      addToast(t("circulation.checkOutFailed", { message: (e as Error).message }), "error");
      throw e;
    }
    addToast(t("circulation.lentTo", { title: book.title, name: fullName(member) }), "success");
    onDone();
  };

  const listClass =
    "mt-2 max-h-44 divide-y divide-gray-100 overflow-y-auto overscroll-contain rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-700";
  const chosenClass =
    "flex flex-col gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3.5 py-3 dark:border-gray-700 dark:bg-gray-800/60 sm:flex-row sm:items-center sm:justify-between";

  return (
    <Modal
      isOpen
      title={t("circulation.checkOutTitle")}
      confirmText={loading ? t("circulation.checkingOut") : t("circulation.checkOutConfirm")}
      cancelText={t("circulation.cancel")}
      onConfirm={confirm}
      onCancel={onClose}
      confirmDisabled={!member || !book || atLimit || loading}
      type="form"
      showToast={false}
      size="lg"
    >
      <div className="space-y-5">
        {/* Step 1 — member. A chosen member collapses to a summary so the
            dialog reads as a filled-in form, not two live search boxes. */}
        <div>
          <p className={fieldLabel}>{t("circulation.member")}</p>
          {member ? (
            <div className={chosenClass}>
              {/* The photo lets the desk check it is the right person. */}
              <div className="flex min-w-0 items-center gap-3">
                <Avatar
                  src={member.profilePicture}
                  firstName={member.firstName}
                  lastName={member.lastName}
                  size="lg"
                  className="shrink-0"
                />
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-gray-900 dark:text-white">{fullName(member)}</p>
                  <p className="break-all text-xs text-gray-500 dark:text-gray-400">
                    {[member.matricule, member.email].filter(Boolean).join(" · ")}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <Tag tone="neutral" size="sm">{categoryLabel(t, member.category)}</Tag>
                    {rule && (
                      <Tag tone={atLimit ? "danger" : "neutral"} size="sm" icon="books">
                        {t("circulation.holds", { held: member.heldLoanCount, count: rule.maxLoans })}
                      </Tag>
                    )}
                    {member.overdueBorrowCount > 0 && (
                      <Tag tone="danger" size="sm" icon="clock">
                        {t("circulation.overdueCount", { count: member.overdueBorrowCount })}
                      </Tag>
                    )}
                    {owed > 0 && (
                      <Tag tone="warning" size="sm" icon="coins">
                        {t("circulation.owed", { amount: formatMoney(owed) })}
                      </Tag>
                    )}
                  </div>
                </div>
              </div>
              <Button size="sm" onClick={() => chooseMember(null)} className="shrink-0 self-start sm:self-auto">
                {t("circulation.change")}
              </Button>
            </div>
          ) : (
            <>
              <SearchInput
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                onClear={() => setMemberSearch("")}
                placeholder={t("circulation.memberSearch")}
              />
              {members.length > 0 && (
                <ul className={listClass}>
                  {members.map((u) => (
                    <li key={u.id}>
                      <button
                        type="button"
                        onClick={() => chooseMember(u)}
                        className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-gray-50 dark:hover:bg-gray-800"
                      >
                        <Avatar src={u.profilePicture} firstName={u.firstName} lastName={u.lastName} size="sm" className="shrink-0" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm text-gray-900 dark:text-white">{fullName(u)}</span>
                          <span className="block truncate text-xs text-gray-500 dark:text-gray-400">
                            {[u.matricule, u.email].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {member && rule && atLimit && (
            <Alert tone="danger" className="mt-3">
              {rule.maxLoans === 0
                ? t("circulation.notAllowed")
                : t("circulation.atLimit", { name: member.firstName, count: member.heldLoanCount })}
            </Alert>
          )}
        </div>

        {/* Step 2 — the book */}
        <div>
          <p className={fieldLabel}>{t("circulation.book")}</p>
          {book ? (
            <div className={chosenClass}>
              <p className="min-w-0 break-words text-sm font-medium text-gray-900 dark:text-white">{book.title}</p>
              <Button size="sm" onClick={() => setBook(null)} className="shrink-0 self-start sm:self-auto">
                {t("circulation.change")}
              </Button>
            </div>
          ) : (
            <>
              <SearchInput
                value={bookSearch}
                onChange={(e) => setBookSearch(e.target.value)}
                onClear={() => setBookSearch("")}
                placeholder={t("circulation.bookSearch")}
              />
              {lendable.length > 0 && (
                <ul className={listClass}>
                  {lendable.map((b) => (
                    <li key={b.id}>
                      <button
                        type="button"
                        disabled={b.available <= 0}
                        onClick={() => setBook(b)}
                        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-gray-800"
                      >
                        <span className="min-w-0 truncate text-sm text-gray-900 dark:text-white">{b.title}</span>
                        <Tag tone={b.available > 0 ? "neutral" : "danger"} size="sm">
                          {b.available > 0 ? t("circulation.free", { count: b.available }) : t("circulation.noneFree")}
                        </Tag>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>

        {/* Step 3 — how long */}
        <div>
          <p className={fieldLabel}>{t("circulation.period")}</p>
          <Segmented
            value={String(days)}
            onChange={(v) => setDays(Number(v))}
            options={withPeriod(rule?.loanDays, CHECKOUT_DAYS).map((d) => ({
              value: String(d),
              label: t("circulation.days", { count: d }),
            }))}
          />
          {member && rule && (
            <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
              {t("circulation.periodHint", { count: rule.loanDays })}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default Circulation;
