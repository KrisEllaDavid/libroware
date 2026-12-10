import React from "react";
import i18n from "@/i18n";
import { ErrorState } from "../ui";
import { isChunkLoadError } from "@/utils/lazyPage";

interface Props {
  /** A new value (another tab, another page) clears the error. */
  resetKey: string;
  children: React.ReactNode;
}

/**
 * Keeps one failing screen from blanking the app around it. A screen whose
 * code could not be downloaded, even after the reload lazyPage tries, offers a
 * reload rather than a retry: React keeps a failed download's error.
 */
export class ScreenBoundary extends React.Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prev: Props) {
    // A new screen gets a clean slate, or one broken screen wedges the rest.
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const t = i18n.t.bind(i18n);
    if (isChunkLoadError(error)) {
      return (
        <ErrorState
          title={t("common.notReached")}
          message={t("common.notReachedText")}
          retryLabel={t("common.reload")}
          onRetry={() => window.location.reload()}
        />
      );
    }
    return (
      <ErrorState
        title={t("common.screenFailed")}
        message={error.message}
        retryLabel={t("common.retry")}
        onRetry={() => this.setState({ error: null })}
      />
    );
  }
}
