// Game telemetry client, v1. Copy this file into a game unchanged (it has no dependencies) and
// update it from https://github.com/sachinksha/game-telemetry when the version above changes.
//
// What it does:
// - track(type, data) queues a small raw event. The queue lives in memory and in localStorage,
//   so a crash or a closed tab doesn't lose it; the next visit sends what's left.
// - The queue is sent in batches: when it holds `flushAt` events, every `intervalMs`, when the tab
//   is hidden (sendBeacon), and when the app calls flush() (for example at the end of a game).
// - Each time the tab is hidden it records 'app_hidden' with the app's pageState(), so the point
//   where players stop is visible later.
// - Every batch says which app, app version, build and event schema it comes from, so data from
//   different versions can be told apart later.
// - Uncaught errors become 'error' events (at most 5 per session, each kind once).
// - report() sends a bug report or idea straight away, with the recent events attached.
//
// What it doesn't do: no cookies, no names, no IP addresses (the collector drops those), and
// nothing at all when the player opted out, the browser asks not to be tracked (Global Privacy
// Control or Do Not Track), the browser is automated, or no endpoint is configured.

export const TELEMETRY_CLIENT_VERSION = 1;
export const SCHEMA_VERSION = 1;

export type EventData = Record<string, unknown>;
export type QueuedEvent = { seq: number; t: number; type: string; data: EventData };
export type ReportCategory = 'blocked' | 'wrong' | 'idea';

export type TelemetryOptions = {
  /** Collector base URL, e.g. https://game-telemetry.example.workers.dev. Empty or undefined turns telemetry off. */
  readonly endpoint: string | undefined;
  readonly app: string;
  readonly appVersion: string;
  readonly build: string;
  /** Send when this many events are waiting. */
  readonly flushAt?: number;
  /** Send waiting events this often. */
  readonly intervalMs?: number;
  /** Keep at most this many unsent events; the oldest go first. */
  readonly maxQueue?: number;
  /** Extra fields for the session_start event (screen, game-specific settings). */
  readonly sessionData?: () => EventData;
  /**
   * Where the player is (screen, game, deal). Sent as an 'app_hidden' event each time the tab is
   * hidden, which is how abandoned games show up: the last app_hidden before a session goes quiet.
   */
  readonly pageState?: () => EventData;
  // For tests:
  readonly window?: Window & typeof globalThis;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly random?: () => number;
};

export type Telemetry = {
  /** True when events are being collected. */
  readonly enabled: boolean;
  /** Why it is off, or null when on. */
  readonly offReason: 'no-endpoint' | 'opted-out' | 'browser-signal' | 'automated' | 'no-storage' | null;
  readonly installId: string;
  readonly sessionId: string;
  track(type: string, data?: EventData): void;
  flush(): Promise<void>;
  /** The player's choice, kept in localStorage. Turning it off also clears the unsent queue. */
  setOptOut(optOut: boolean): void;
  readonly optedOut: boolean;
  /** The last events tracked this session (also kept while opted out, never sent unless in a report). */
  recent(): readonly QueuedEvent[];
  /** Sends a bug report or idea now. Works when tracking is off: the player chose to send it. */
  report(input: { category: ReportCategory; message: string; contact?: string; context?: EventData }): Promise<{ ok: true; id: number } | { ok: false }>;
  dispose(): void;
};

const RECENT = 30;
const MAX_ERRORS = 5;
const BEACON_LIMIT = 60_000; // keepalive and sendBeacon bodies are capped at 64 KB in total

export function createTelemetry(options: TelemetryOptions): Telemetry {
  const win = options.window ?? (typeof window === 'undefined' ? undefined : window);
  const doFetch = options.fetch ?? (typeof fetch === 'undefined' ? undefined : fetch.bind(globalThis));
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const flushAt = options.flushAt ?? 20;
  const intervalMs = options.intervalMs ?? 60_000;
  const maxQueue = options.maxQueue ?? 200;
  const endpoint = options.endpoint?.replace(/\/+$/, '') ?? '';
  const key = (name: string) => `${options.app}:telemetry:${name}`;

  const local = safeStorage(() => win?.localStorage);
  const session = safeStorage(() => win?.sessionStorage);

  const newId = () => Array.from({ length: 16 }, () => Math.floor(random() * 36).toString(36)).join('');
  let installId = local.get(key('install'));
  if (!installId) {
    installId = newId();
    local.set(key('install'), installId);
  }
  let sessionId = session.get(key('session'));
  const newSession = !sessionId;
  if (!sessionId) {
    sessionId = newId();
    session.set(key('session'), sessionId);
  }
  let seq = Number(session.get(key('seq')) ?? 0);

  let optedOut = local.get(key('optout')) === '1';
  const nav = win?.navigator as (Navigator & { globalPrivacyControl?: boolean }) | undefined;
  const browserSignal = nav?.globalPrivacyControl === true || nav?.doNotTrack === '1';
  const automated = nav?.webdriver === true;

  const offReason = (): Telemetry['offReason'] =>
    !endpoint || !doFetch ? 'no-endpoint' : optedOut ? 'opted-out' : browserSignal ? 'browser-signal' : automated ? 'automated' : !local.works ? 'no-storage' : null;

  /** Unsent events. Each batch on the wire belongs to one session, so the session travels with them. */
  type Pending = { sessionId: string; event: QueuedEvent };
  let queue: Pending[] = readQueue();
  const recentEvents: QueuedEvent[] = [];
  const errorKinds = new Set<string>();
  let sending = false;
  let failures = 0;
  let retryAt = 0;

  function readQueue(): Pending[] {
    try {
      const parsed: unknown = JSON.parse(local.get(key('queue')) ?? '[]');
      return Array.isArray(parsed) ? (parsed as Pending[]) : [];
    } catch {
      return [];
    }
  }
  const saveQueue = () => local.set(key('queue'), queue.length ? JSON.stringify(queue) : null);

  function track(type: string, data: EventData = {}): void {
    seq += 1;
    session.set(key('seq'), String(seq));
    const event = { seq, t: now(), type, data };
    recentEvents.push(event);
    if (recentEvents.length > RECENT) recentEvents.shift();
    if (offReason()) return;
    queue.push({ sessionId: sessionId!, event });
    if (queue.length > maxQueue) {
      const dropped = queue.length - maxQueue;
      queue = queue.slice(dropped);
    }
    saveQueue();
    if (queue.length >= flushAt) void flush();
  }

  /** Groups the queue into batches of one session each, under `limit` bytes. */
  function batches(limit: number): { body: string; count: number }[] {
    const out: { body: string; count: number }[] = [];
    let i = 0;
    while (i < queue.length) {
      const sid = queue[i]!.sessionId;
      const events: QueuedEvent[] = [];
      let size = 300;
      while (i < queue.length && queue[i]!.sessionId === sid && events.length < 100) {
        const length = JSON.stringify(queue[i]!.event).length + 1;
        if (events.length > 0 && size + length > limit) break;
        events.push(queue[i]!.event);
        size += length;
        i += 1;
      }
      out.push({
        count: events.length,
        body: JSON.stringify({ schema: SCHEMA_VERSION, app: options.app, appVersion: options.appVersion, build: options.build, installId, sessionId: sid, events }),
      });
    }
    return out;
  }

  async function flush(): Promise<void> {
    if (sending || offReason() || queue.length === 0 || now() < retryAt) return;
    sending = true;
    try {
      for (const { body, count } of batches(200_000)) {
        const response = await doFetch!(`${endpoint}/v1/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
          body,
          keepalive: body.length < BEACON_LIMIT,
        });
        // A 4xx means the collector will never take this batch: drop it rather than retry forever.
        if (!response.ok && response.status !== 400 && response.status !== 413) throw new Error(`HTTP ${response.status}`);
        queue = queue.slice(count);
        saveQueue();
      }
      failures = 0;
      retryAt = 0;
    } catch {
      failures += 1;
      retryAt = now() + Math.min(30 * 60_000, 5_000 * 2 ** failures);
    } finally {
      sending = false;
    }
  }

  /** The tab is going away: hand what fits to the browser, which sends it even after the page closes. */
  function beacon(): void {
    if (offReason() || queue.length === 0 || !nav?.sendBeacon) return void flush();
    const sent: number[] = [];
    for (const { body, count } of batches(BEACON_LIMIT)) {
      if (body.length >= BEACON_LIMIT || !nav.sendBeacon(`${endpoint}/v1/events`, new Blob([body], { type: 'text/plain' }))) break;
      sent.push(count);
    }
    queue = queue.slice(sent.reduce((a, b) => a + b, 0));
    saveQueue();
  }

  function captureError(message: string, stack: string | undefined, source: string): void {
    const top = (stack ?? '').split('\n').find((line) => /\d+:\d+/.test(line))?.trim() ?? '';
    const kind = `${message}|${top}`.slice(0, 300);
    if (errorKinds.has(kind) || errorKinds.size >= MAX_ERRORS) return;
    errorKinds.add(kind);
    track('error', { source, message: message.slice(0, 500), stack: (stack ?? '').slice(0, 2000), fingerprint: hash(kind) });
  }

  const onError = (e: ErrorEvent) => captureError(String(e.message || e.error), e.error instanceof Error ? e.error.stack : undefined, 'error');
  const onRejection = (e: PromiseRejectionEvent) => {
    const reason: unknown = e.reason;
    captureError(reason instanceof Error ? reason.message : String(reason), reason instanceof Error ? reason.stack : undefined, 'unhandledrejection');
  };
  const onVisibility = () => {
    if (win?.document.visibilityState !== 'hidden') return;
    if (options.pageState) track('app_hidden', options.pageState());
    beacon();
  };
  const onOnline = () => {
    retryAt = 0;
    void flush();
  };

  win?.addEventListener('error', onError);
  win?.addEventListener('unhandledrejection', onRejection);
  win?.addEventListener('pagehide', beacon);
  win?.addEventListener('online', onOnline);
  win?.document.addEventListener('visibilitychange', onVisibility);
  const timer = win ? win.setInterval(() => void flush(), intervalMs) : null;

  // Events left over from an earlier visit go out now; a new session's own events wait for a batch.
  const leftovers = queue.length > 0;
  if (newSession) track('session_start', { ...deviceFacts(win), ...options.sessionData?.() });
  if (leftovers) void flush();

  return {
    get enabled() {
      return offReason() === null;
    },
    get offReason() {
      return offReason();
    },
    installId,
    sessionId,
    track,
    flush,
    get optedOut() {
      return optedOut;
    },
    setOptOut(value) {
      optedOut = value;
      local.set(key('optout'), value ? '1' : null);
      if (value) {
        queue = [];
        saveQueue();
      }
    },
    recent: () => [...recentEvents],
    async report({ category, message, contact, context = {} }) {
      if (!endpoint || !doFetch) return { ok: false };
      try {
        const response = await doFetch(`${endpoint}/v1/reports`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
          body: JSON.stringify({
            app: options.app,
            appVersion: options.appVersion,
            build: options.build,
            installId,
            sessionId,
            category,
            message,
            contact: contact?.trim() || null,
            context: { device: deviceFacts(win), recent: [...recentEvents], ...context },
          }),
        });
        if (!response.ok) return { ok: false };
        const body = (await response.json()) as { id?: number };
        return { ok: true, id: body.id ?? 0 };
      } catch {
        return { ok: false };
      }
    },
    dispose() {
      win?.removeEventListener('error', onError);
      win?.removeEventListener('unhandledrejection', onRejection);
      win?.removeEventListener('pagehide', beacon);
      win?.removeEventListener('online', onOnline);
      win?.document.removeEventListener('visibilitychange', onVisibility);
      if (timer !== null) win?.clearInterval(timer);
    },
  };
}

/** Raw facts about the device. The user agent is kept whole and parsed during analysis, not here. */
export function deviceFacts(win: (Window & typeof globalThis) | undefined): EventData {
  if (!win) return {};
  const nav = win.navigator;
  let referrer: string | null = null;
  try {
    const host = win.document.referrer ? new URL(win.document.referrer).hostname : '';
    referrer = host && host !== win.location.hostname ? host : null;
  } catch {
    // Unreadable referrer: leave it out.
  }
  let timeZone: string | null = null;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // Old browser.
  }
  return {
    ua: nav.userAgent,
    lang: nav.language,
    tz: timeZone,
    screen: [win.screen?.width ?? 0, win.screen?.height ?? 0],
    viewport: [win.innerWidth, win.innerHeight],
    dpr: win.devicePixelRatio,
    touch: (nav.maxTouchPoints ?? 0) > 0,
    standalone: win.matchMedia?.('(display-mode: standalone)').matches ?? false,
    host: win.location.hostname,
    referrer,
    ref: new URLSearchParams(win.location.search).get('ref'),
  };
}

/** A short stable hash (FNV-1a), for grouping errors of the same kind. */
export function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Storage that never throws (private windows and blocked site data throw on access). */
function safeStorage(get: () => Storage | undefined) {
  let store: Storage | undefined;
  try {
    store = get();
    store?.setItem('__t', '1');
    store?.removeItem('__t');
  } catch {
    store = undefined;
  }
  return {
    works: store !== undefined,
    get: (name: string): string | null => {
      try {
        return store?.getItem(name) ?? null;
      } catch {
        return null;
      }
    },
    set: (name: string, value: string | null): void => {
      try {
        if (value === null) store?.removeItem(name);
        else store?.setItem(name, value);
      } catch {
        // Full or blocked: carry on without it.
      }
    },
  };
}
