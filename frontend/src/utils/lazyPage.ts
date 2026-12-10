import { lazy, type ComponentType } from "react";

/**
 * A screen's code, downloaded the first time it is opened rather than with the
 * app.
 *
 * Once a new version is installed, the old version's files are gone: a page
 * opened before then fails to fetch a screen it had not opened yet. That page
 * reloads once, into the new version. A second failure soon after (the server
 * cannot be reached) is left to the screen's error boundary.
 */
export function lazyPage<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  return lazy(() =>
    load().catch((error: unknown) => {
      if (isChunkLoadError(error) && reloadOnce()) return new Promise<never>(() => {});
      throw error;
    }),
  );
}

/** The messages browsers give when a dynamically imported file cannot be fetched. */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /dynamically imported module|importing a module script failed|unable to preload css|failed to load module script/i.test(
    message,
  );
}

const RELOADED_AT = "libroware_reloaded_for_update";

/** Reloads the page, unless it was just reloaded for this reason. */
function reloadOnce(): boolean {
  const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
  if (Date.now() - last < 30_000) return false;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  window.location.reload();
  return true;
}
