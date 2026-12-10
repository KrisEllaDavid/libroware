import React, { useState, useEffect, useMemo } from "react";
import { useAuth } from "../context/AuthContext";
import MembersPage from "./members/MembersPage";
import BookManagement from "./admin/BookManagement";
import AuthorManagement from "./admin/AuthorManagement";
import CategoryManagement from "./admin/CategoryManagement";
import FinesManagement from "./admin/FinesManagement";
import DeletedRecords from "./admin/DeletedRecords";
import AuditLogViewer from "./admin/AuditLogViewer";
import AnalyticsDashboard from "./dashboard/AnalyticsDashboard";
import PendingRequests from "./admin/PendingRequests";
import HistoryPage from "./admin/HistoryPage";
import SettingsPage from "./settings/SettingsPage";
import ImportsPage from "./imports/ImportsPage";
import { useInstitution } from "../context/InstitutionContext";
import { useLocation, useNavigate, Navigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@apollo/client";
import { PENDING_REQUEST_COUNT } from "../graphql/queries";
import { ErrorState, TabItem, Tabs } from "./ui";

/** Guards a tab's subtree so one failing query can't blank the whole panel. */
class TabBoundary extends React.Component<
  { tab: string; children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prev: { tab: string }) {
    // A new tab gets a clean slate — otherwise one broken tab wedges the panel.
    if (prev.tab !== this.props.tab && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <ErrorState
          title="This section could not be loaded"
          message={this.state.error.message}
          onRetry={() => this.setState({ error: null })}
        />
      );
    }
    return <>{this.props.children}</>;
  }
}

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

      <TabBoundary tab={activeTab}>
        {/* Keyed so a tab switch remounts rather than reconciling a completely
            different screen into the previous one's DOM — which is what made
            the transition between tabs flash stale rows. */}
        <div key={activeTab} className="animate-fade-in">
          {renderTabContent()}
        </div>
      </TabBoundary>
    </div>
  );
};

export default AdminPanel;
