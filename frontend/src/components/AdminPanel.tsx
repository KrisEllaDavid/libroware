import React, { Suspense, useState, useEffect, useMemo } from "react";
import { useAuth } from "../context/AuthContext";
import { useInstitution } from "../context/InstitutionContext";
import { useLocation, useNavigate, Navigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@apollo/client";
import { PENDING_REQUEST_COUNT } from "../graphql/queries";
import { Spinner, TabItem, Tabs } from "./ui";
import { ScreenBoundary } from "./common/ScreenBoundary";
import { lazyPage } from "../utils/lazyPage";

// Each tab's code is fetched the first time the tab is opened: the charts
// (recharts) only with the dashboard, the import centre only for admins.
const AnalyticsDashboard = lazyPage(() => import("./dashboard/AnalyticsDashboard"));
const MembersPage = lazyPage(() => import("./members/MembersPage"));
const BookManagement = lazyPage(() => import("./admin/BookManagement"));
const AuthorManagement = lazyPage(() => import("./admin/AuthorManagement"));
const CategoryManagement = lazyPage(() => import("./admin/CategoryManagement"));
const PendingRequests = lazyPage(() => import("./admin/PendingRequests"));
const HistoryPage = lazyPage(() => import("./admin/HistoryPage"));
const FinesManagement = lazyPage(() => import("./admin/FinesManagement"));
const ImportsPage = lazyPage(() => import("./imports/ImportsPage"));
const SettingsPage = lazyPage(() => import("./settings/SettingsPage"));
const DeletedRecords = lazyPage(() => import("./admin/DeletedRecords"));
const AuditLogViewer = lazyPage(() => import("./admin/AuditLogViewer"));

/**
 * Staff only. A role can change while the page is open (an admin's edit
 * reaches the session at once): someone who is no longer staff is sent to
 * their dashboard.
 */
const AdminPanel: React.FC = () => {
  const { isAdmin, isLibrarian } = useAuth();
  if (!isAdmin() && !isLibrarian()) return <Navigate to="/dashboard" replace />;
  return <AdminTabs />;
};

const AdminTabs: React.FC = () => {
  const { isAdmin } = useAuth();
  const { finesEnabled } = useInstitution();
  const location = useLocation();
  const { t } = useTranslation();
  const { data: pendingData } = useQuery<{ borrowsCount: number }>(PENDING_REQUEST_COUNT, {
    fetchPolicy: "cache-and-network",
  });
  const pendingCount = pendingData?.borrowsCount ?? 0;

  const tabs: TabItem[] = useMemo(() => {
    const base: TabItem[] = [
      { id: "home", label: t("admin.tabs.home"), icon: "chart" },
      { id: "users", label: t("admin.tabs.users"), icon: "users" },
      { id: "books", label: t("admin.tabs.books"), icon: "books" },
      { id: "authors", label: t("admin.tabs.authors"), icon: "user" },
      { id: "categories", label: t("admin.tabs.categories"), icon: "tag" },
      { id: "pending", label: t("admin.tabs.pending"), icon: "inbox", count: pendingCount, tone: "attention" },
      { id: "history", label: t("admin.tabs.history"), icon: "history" },
    ];
    // Institutions that don't charge fines never see them.
    if (finesEnabled) base.push({ id: "fines", label: t("admin.tabs.fines"), icon: "coins" });
    if (isAdmin()) {
      base.push(
        { id: "imports", label: t("admin.tabs.imports", "Import"), icon: "upload" },
        { id: "settings", label: t("admin.tabs.settings", "Settings"), icon: "settings" },
        { id: "deleted", label: t("admin.tabs.deleted", "Recycle bin"), icon: "trash" },
        { id: "audit", label: t("admin.tabs.audit", "Audit log"), icon: "shield" }
      );
    }
    return base;
  }, [t, isAdmin, finesEnabled, pendingCount]);

  // The address leads and the tab follows: a link (a notification, the
  // dashboard's "Review requests"), Back and a reload all land on the tab the
  // address names. Choosing a tab goes through the router too, so the two
  // never disagree.
  const navigate = useNavigate();
  const tabInUrl = () => {
    const wanted = new URLSearchParams(location.search).get("tab");
    return wanted && tabs.some((tab) => tab.id === wanted) ? wanted : "home";
  };
  const [activeTab, setActiveTab] = useState<string>(tabInUrl);

  // Also when the tabs themselves change: a link to Fines lands there once the
  // settings that show the tab have loaded, and leaves it if fines are
  // switched off while it is open.
  const tabIds = tabs.map((tab) => tab.id).join(",");
  useEffect(() => {
    setActiveTab(tabInUrl());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search, tabIds]);

  const chooseTab = (id: string) => {
    if (id === activeTab) return;
    setActiveTab(id);
    // Only the tab: other parameters (a list's view) belong to the tab left.
    navigate({ search: `?tab=${id}` });
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case "home":       return <AnalyticsDashboard />;
      case "users":      return <MembersPage />;
      case "books":      return <BookManagement />;
      case "authors":    return <AuthorManagement />;
      case "categories": return <CategoryManagement />;
      case "pending":    return <PendingRequests />;
      case "history":    return <HistoryPage />;
      case "fines":      return <FinesManagement />;
      case "imports":    return <ImportsPage />;
      case "settings":   return <SettingsPage />;
      case "deleted":    return <DeletedRecords />;
      case "audit":      return <AuditLogViewer />;
      default:           return null;
    }
  };

  return (
    <div className="app-shell pb-10 pt-6 sm:pt-8">
      {/*
        The tab bar sticks under the fixed nav via `top-[var(--nav-h)]` rather
        than a hardcoded `top-16`, so the two can never drift apart. It also
        bleeds to the shell's gutters so the underline runs the full width of
        the content instead of stopping short of it.
      */}
      <Tabs
        items={tabs}
        active={activeTab}
        onChange={chooseTab}
        sticky
        className="mb-6 sm:mb-8"
      />

      <ScreenBoundary resetKey={activeTab}>
        {/* Keyed so a tab switch remounts rather than reconciling a completely
            different screen into the previous one's DOM — which is what made
            the transition between tabs flash stale rows. */}
        <div key={activeTab} className="animate-fade-in">
          <Suspense
            fallback={
              <div className="flex min-h-[40vh] items-center justify-center">
                <Spinner size={24} className="text-gray-400" />
              </div>
            }
          >
            {renderTabContent()}
          </Suspense>
        </div>
      </ScreenBoundary>
    </div>
  );
};

export default AdminPanel;
