/**
 * Live updates: keeps what is on screen in step with the server.
 *
 * The API announces each change, on a stream (GET /events), to the people
 * allowed to see it. An announcement names only the kinds of record that
 * changed; this refetches the queries on screen, so lists, counts, badges and
 * photos show a change within a moment, whoever made it and wherever.
 *
 * The stream is held while the tab is visible. A hidden tab lets it go after
 * a short while (phones suspend background tabs anyway, and over plain HTTP a
 * browser allows only six connections per server), then catches up when it
 * is shown again. A stream that falls silent is replaced: the server sends a
 * heartbeat every 25 seconds.
 */

import { useEffect } from 'react';
import { type ApolloClient, useApolloClient } from '@apollo/client';
import { AUTH_EXPIRED_EVENT } from '../apollo-client';
import { getApiUrl } from '../config/api';

const HIDDEN_GRACE_MS = 15_000;
const SILENCE_MS = 60_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** Someone else's change: spread over this long, so a busy desk does not have every phone ask at once. */
const SPREAD_MS = 1_000;
/**
 * A safety brake. Past this many refetches in the window, the next waits a
 * while: should anything ever loop (a read that is announced as a change),
 * the screen slows down instead of hammering the server.
 */
const BURST = 8;
const BURST_WINDOW_MS = 20_000;
const BRAKE_MS = 15_000;

const eventsUrl = () => getApiUrl().replace(/graphql\/?$/, 'events');

export function startLiveUpdates(client: ApolloClient<object>): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  /** Changes may have been missed while no stream was open: refetch on the next one. */
  let missed = false;
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let refetchTimer: ReturnType<typeof setTimeout> | undefined;
  let refetchAt = 0;
  let refetching = false;
  let again = false;
  const recent: number[] = [];

  const refetchNow = async () => {
    refetchTimer = undefined;
    if (refetching) {
      again = true;
      return;
    }
    refetching = true;
    recent.push(Date.now());
    try {
      await client.refetchQueries({ include: 'active' });
    } catch {
      // Each query reports its own error where it is shown.
    } finally {
      refetching = false;
      if (again) {
        again = false;
        refetch(0);
      }
    }
  };

  /** Refetch what is on screen within `within` ms; an earlier request wins. */
  const refetch = (within: number) => {
    const now = Date.now();
    while (recent.length > 0 && recent[0] < now - BURST_WINDOW_MS) recent.shift();
    const braked = recent.length >= BURST ? recent[recent.length - 1] + BRAKE_MS : 0;
    const at = Math.max(now + 100 + Math.random() * within, braked);
    if (refetchTimer && refetchAt <= at) return;
    clearTimeout(refetchTimer);
    refetchAt = at;
    refetchTimer = setTimeout(refetchNow, at - Date.now());
  };

  const disconnect = () => {
    clearTimeout(silenceTimer);
    if (controller) {
      controller.abort();
      controller = null;
      missed = true;
    }
  };

  const retryLater = () => {
    failures += 1;
    const wait = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (failures - 1));
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, wait * (0.75 + Math.random() / 2));
  };

  const onEvent = (block: string) => {
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (event === 'ready') {
      failures = 0;
      if (missed) {
        missed = false;
        refetch(0);
      }
    } else if (event === 'change') {
      let mine = true;
      try {
        mine = (JSON.parse(data) as { mine?: boolean }).mine !== false;
      } catch {
        // An unreadable event still means something changed.
      }
      refetch(mine ? 0 : SPREAD_MS);
    }
  };

  async function connect(): Promise<void> {
    clearTimeout(retryTimer);
    if (stopped || controller || document.visibilityState === 'hidden' || !navigator.onLine) return;
    const own = new AbortController();
    controller = own;
    const watch = () => {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        if (controller === own) disconnect();
        void connect();
      }, SILENCE_MS);
    };

    watch();
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(eventsUrl(), {
        headers: { Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        credentials: 'include',
        cache: 'no-store',
        signal: own.signal,
      });
      if (res.status === 401) {
        stopped = true;
        window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
        return;
      }
      if (!res.ok || !res.body || !res.headers.get('content-type')?.startsWith('text/event-stream')) {
        throw new Error(`events: ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        watch();
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          onEvent(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
        }
      }
      // The server ended the stream: it restarted, or the session expired.
      throw new Error('events: closed');
    } catch {
      if (own.signal.aborted || stopped) return;
      if (controller === own) {
        controller = null;
        missed = true;
      }
      clearTimeout(silenceTimer);
      retryLater();
    }
  }

  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(disconnect, HIDDEN_GRACE_MS);
    } else {
      clearTimeout(hideTimer);
      failures = 0;
      void connect();
    }
  };
  const onOnline = () => {
    failures = 0;
    void connect();
  };
  const onOffline = () => disconnect();
  // Leaving the page. A page the browser keeps for Back (the back/forward
  // cache) would otherwise hold its stream, one of the six connections, until
  // the cache drops it: the next pages waited on it for their files and data.
  const onPageHide = () => disconnect();
  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    failures = 0;
    void connect();
  };

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  void connect();

  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
    clearTimeout(retryTimer);
    clearTimeout(hideTimer);
    clearTimeout(refetchTimer);
    disconnect();
  };
}

/** Holds the stream for the signed-in user; `userId` null holds none. */
export function useLiveUpdates(userId: string | null | undefined): void {
  const client = useApolloClient();
  useEffect(() => (userId ? startLiveUpdates(client) : undefined), [userId, client]);
}
