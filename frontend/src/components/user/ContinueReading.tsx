import React from "react";
import { useQuery } from "@apollo/client";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CONTINUE_READING } from "../../graphql/queries";
import type { ReadingProgress } from "../../types";
import { BookCover, Card, CardHeader } from "../ui";

/**
 * The e-books a member has open, newest first, each a tap away from the page
 * they stopped on. Renders nothing until they have opened one.
 */
const ContinueReading: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { data } = useQuery<{ continueReading: ReadingProgress[] }>(CONTINUE_READING, {
    variables: { take: 4 },
    fetchPolicy: "cache-and-network",
  });
  const items = data?.continueReading ?? [];
  if (items.length === 0) return null;
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 });

  return (
    <Card>
      <CardHeader bare title={t("ebooks.continueTitle")} />
      <ul className="grid gap-3 p-4 pt-0 sm:grid-cols-2 sm:p-5 sm:pt-0">
        {items.map((item) => {
          const file = item.ebookFile!;
          const book = file.book;
          return (
            <li key={file.id}>
              <Link
                to={`/read/${file.id}`}
                className="group flex items-center gap-3 rounded-xl border border-gray-200 p-3 transition-colors hover:border-emerald-300 hover:bg-emerald-50/50 dark:border-gray-700 dark:hover:border-emerald-800 dark:hover:bg-emerald-950/20"
              >
                <div className="h-16 w-11 shrink-0 overflow-hidden rounded-md shadow-xs">
                  <BookCover title={book.title} src={book.coverImage} size="sm" rounded="rounded-md" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">{book.title}</p>
                  <p className="truncate text-xs text-gray-500 dark:text-gray-400">
                    {[
                      file.label,
                      // An EPUB has no pages to name: the bar below says how far.
                      file.format === "EPUB" ? null : t("ebooks.pageOf", { page: item.position, total: file.pageCount ?? "?" }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
                      <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.round(item.fraction * 100)}%` }} />
                    </div>
                    <span data-numeric className="text-2xs font-medium text-gray-500 dark:text-gray-400">
                      {percent.format(item.fraction)}
                    </span>
                  </div>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
};

export default ContinueReading;
