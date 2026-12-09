import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * A search box that queries the server as you type, without a request per
 * keystroke: `term` follows `search` a quarter of a second behind.
 */
export function useSearchTerm(delay = 250) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), delay);
    return () => clearTimeout(timer);
  }, [search, delay]);
  const clear = () => {
    setSearch("");
    setTerm("");
  };
  return { search, setSearch, term, clear };
}

/** The page of a paged list, back to the first whenever the filters change. */
export function usePage(resetOn: unknown[]) {
  const [page, setPage] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setPage(0), resetOn);
  return [page, setPage] as const;
}

/**
 * Steps back when the page's last row leaves (a request approved, a book
 * returned), so the list never shows an empty page while others are full.
 */
export function useKeepPageInRange(
  total: number | undefined,
  pageSize: number,
  page: number,
  setPage: (page: number) => void,
) {
  useEffect(() => {
    if (total === undefined) return;
    const last = Math.max(0, Math.ceil(total / pageSize) - 1);
    if (page > last) setPage(last);
  }, [total, pageSize, page, setPage]);
}

/**
 * "Jan 5, 2026" / "5 janv. 2026", in the language on screen; with the time
 * too when asked ("Jan 5, 2026, 2:32 PM").
 */
export function useDay(withTime = false) {
  const { i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" as const } : {}),
  });
  return (value: string | null | undefined) => {
    if (!value) return "—";
    const d = new Date(value);
    return isNaN(d.getTime()) ? "—" : format.format(d);
  };
}
