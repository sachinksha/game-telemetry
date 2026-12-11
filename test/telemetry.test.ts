// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTelemetry, hash, type TelemetryOptions } from '../client/telemetry.ts';

type Sent = { url: string; body: { sessionId: string; events: { seq: number; type: string; data: Record<string, unknown> }[] } & Record<string, unknown> };

function harness(overrides: Partial<TelemetryOptions> = {}, status = 200) {
  const sent: Sent[] = [];
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ ok: true, id: 7 }), { status });
  });
  const telemetry = createTelemetry({
    endpoint: 'https://collector.example/',
    app: 'test-game',
    appVersion: '1.2.3',
    build: 'abc1234',
    fetch: fetchMock as unknown as typeof fetch,
    flushAt: 3,
    ...overrides,
  });
  return { telemetry, sent, fetchMock };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(navigator, 'webdriver', { value: false, configurable: true });
});
afterEach(() => vi.restoreAllMocks());

describe('createTelemetry', () => {
  it('starts a session and sends batches with the versions', async () => {
    const { telemetry, sent } = harness();
    telemetry.track('game_start', { players: 3 });
    telemetry.track('game_end');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.url).toBe('https://collector.example/v1/events');
    expect(sent[0]!.body).toMatchObject({ schema: 1, app: 'test-game', appVersion: '1.2.3', build: 'abc1234', sessionId: telemetry.sessionId, installId: telemetry.installId });
    expect(sent[0]!.body.events.map((e) => [e.seq, e.type])).toEqual([
      [1, 'session_start'],
      [2, 'game_start'],
      [3, 'game_end'],
    ]);
    expect(sent[0]!.body.events[0]!.data).toHaveProperty('ua');
    expect(localStorage.getItem('test-game:telemetry:queue')).toBeNull();
    telemetry.dispose();
  });

  it('keeps the same install across sessions and the same session across reloads', () => {
    const first = harness().telemetry;
    first.dispose();
    const reload = harness().telemetry;
    expect(reload.sessionId).toBe(first.sessionId);
    reload.dispose();
    sessionStorage.clear();
    const next = harness().telemetry;
    expect(next.installId).toBe(first.installId);
    expect(next.sessionId).not.toBe(first.sessionId);
    next.dispose();
  });

  it('keeps unsent events for the next visit when sending fails', async () => {
    const { telemetry, fetchMock } = harness({}, 500);
    telemetry.track('a');
    telemetry.track('b');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(JSON.parse(localStorage.getItem('test-game:telemetry:queue')!)).toHaveLength(3);
    telemetry.dispose();

    sessionStorage.clear();
    const next = harness({ flushAt: 100 });
    await vi.waitFor(() => expect(next.sent.length).toBeGreaterThanOrEqual(1));
    // The old session's events go in their own batch, under their own session id.
    expect(next.sent[0]!.body.sessionId).toBe(telemetry.sessionId);
    expect(next.sent[0]!.body.events.map((e) => e.type)).toEqual(['session_start', 'a', 'b']);
    next.telemetry.dispose();
  });

  it('caps the queue, dropping the oldest', () => {
    const { telemetry } = harness({ flushAt: 1000, maxQueue: 5, endpoint: 'https://collector.example' }, 500);
    for (let i = 0; i < 10; i += 1) telemetry.track(`e${i}`);
    const queue = JSON.parse(localStorage.getItem('test-game:telemetry:queue')!) as { event: { type: string } }[];
    expect(queue.map((p) => p.event.type)).toEqual(['e5', 'e6', 'e7', 'e8', 'e9']);
    telemetry.dispose();
  });

  it('sends nothing when opted out, without an endpoint, or when the browser asks', async () => {
    const optOut = harness({ flushAt: 1 });
    await vi.waitFor(() => expect(optOut.sent).toHaveLength(1));
    optOut.telemetry.setOptOut(true);
    optOut.telemetry.track('x');
    expect(optOut.telemetry.offReason).toBe('opted-out');
    expect(optOut.sent).toHaveLength(1);
    expect(optOut.telemetry.recent().at(-1)?.type).toBe('x');
    optOut.telemetry.dispose();

    expect(harness({ endpoint: '' }).telemetry.offReason).toBe('no-endpoint');
    localStorage.clear();
    Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true });
    const automated = harness({ flushAt: 1 });
    expect(automated.telemetry.offReason).toBe('automated');
    expect(automated.fetchMock).not.toHaveBeenCalled();
  });

  it('records each kind of uncaught error once, at most five', async () => {
    const { telemetry } = harness({ flushAt: 1000 });
    const fire = (message: string) => window.dispatchEvent(new ErrorEvent('error', { message, error: new Error(message) }));
    fire('boom');
    fire('boom');
    for (let i = 0; i < 10; i += 1) fire(`other ${i}`);
    const errors = telemetry.recent().filter((e) => e.type === 'error');
    expect(errors).toHaveLength(5);
    expect(errors[0]!.data).toMatchObject({ source: 'error', message: 'boom' });
    expect(typeof errors[0]!.data.fingerprint).toBe('string');
    telemetry.dispose();
  });

  it('sends a report with recent events even when opted out', async () => {
    const { telemetry, sent } = harness({ flushAt: 1000 });
    telemetry.setOptOut(true);
    telemetry.track('deal_end', { dealIndex: 0 });
    const result = await telemetry.report({ category: 'wrong', message: 'Score looks off', context: { record: { seed: 's' } } });
    expect(result).toEqual({ ok: true, id: 7 });
    expect(sent[0]!.url).toBe('https://collector.example/v1/reports');
    expect(sent[0]!.body).toMatchObject({ category: 'wrong', message: 'Score looks off', contact: null, context: { record: { seed: 's' } } });
    expect((sent[0]!.body.context as { recent: { type: string }[] }).recent.map((e) => e.type)).toContain('deal_end');
    telemetry.dispose();
  });

  it('records where the player was when the tab is hidden, and beacons the queue', () => {
    const beacons: string[] = [];
    Object.defineProperty(navigator, 'sendBeacon', { value: (_url: string, blob: Blob) => (beacons.push(String(blob.size)), true), configurable: true });
    const { telemetry } = harness({ flushAt: 1000, pageState: () => ({ screen: 'game', dealIndex: 2 }) });
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(telemetry.recent().at(-1)).toMatchObject({ type: 'app_hidden', data: { screen: 'game', dealIndex: 2 } });
    expect(beacons).toHaveLength(1);
    expect(localStorage.getItem('test-game:telemetry:queue')).toBeNull();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    telemetry.dispose();
  });

  it('hashes stably', () => {
    expect(hash('abc')).toBe(hash('abc'));
    expect(hash('abc')).not.toBe(hash('abd'));
  });
});
