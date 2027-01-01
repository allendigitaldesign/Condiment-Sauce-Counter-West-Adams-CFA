/**
 * Where the counts actually live.
 *
 * There are two implementations behind one small interface:
 *
 *   sheetBackend  the real one — the Google Sheet, through the Apps Script
 *                 web app in apps-script/Code.gs, shared by every iPad
 *   demoBackend   a stand-in that keeps everything in this browser only, used
 *                 when no Sheet address has been configured yet so the app can
 *                 be looked at and tapped before any setup is done
 *
 * Nothing above this file knows which one it is talking to, apart from the
 * `demo` flag it uses to put a warning banner on screen.
 */

import { storeToday } from './dates';
import { ITEM_IDS, type Item } from './items';

export type Counts = Record<string, number>;

/** One batch of taps, sent together. `opId` lets the Sheet ignore a resend. */
export type Batch = {
  opId: string;
  date: string;
  deltas: Counts;
};

export type DayCounts = {
  date: string;
  counts: Counts;
  sheetUrl?: string;
  /**
   * Ids of the seasonal items switched on. Missing from a reply to a batch,
   * and from every reply if the Sheet still has a Code.gs from before
   * seasonal items existed.
   */
  seasonal?: string[];
  /** Seasonal items added in the app, switched on or not. Missing as above. */
  seasonalItems?: Item[];
};

/** A change to the seasonal items, for every device. */
export type SeasonalChange =
  | { seasonal: Record<string, boolean> } // switch on or off
  | { addSeasonal: string } // a new one, by name
  | { removeSeasonal: string }; // one added in the app, by id

/**
 * Something went wrong. `retry` is true when it is worth sending the same
 * thing again later (no wifi, Google having a moment) and false when the Sheet
 * looked at the request and refused it, where sending it again would only be
 * refused again.
 */
export type Failure = { failed: true; retry: boolean; message: string };

/** Every method resolves to the day's counts, or a Failure. */
export type Backend = {
  demo: boolean;
  load(date: string): Promise<DayCounts | Failure>;
  send(batch: Batch): Promise<DayCounts | Failure>;
  changeSeasonal(change: SeasonalChange): Promise<DayCounts | Failure>;
};

export const isFailure = (value: DayCounts | Failure): value is Failure => 'failed' in value;

const failure = (message: string, retry = true): Failure => ({ failed: true, retry, message });

/* --- The real one --------------------------------------------------------- */

const SHEET_URL = import.meta.env.VITE_SHEET_URL?.trim() ?? '';

/**
 * How long to wait for the Sheet before giving up on a request. A request can
 * go unanswered forever (wifi that drops at just the wrong moment), and with
 * only one batch in flight at a time, waiting on it would hold back every tap
 * behind it until the app was reloaded. Longer than the 25 s the script itself
 * may wait for its lock, so a busy Sheet isn't mistaken for a dead connection.
 * Giving up is safe either way: the batch is sent again with the same opId.
 */
const GIVE_UP_AFTER_MS = 30000;

type Reply = {
  ok: boolean;
  error?: string;
  date: string;
  counts: Counts;
  sheetUrl?: string;
  seasonal?: string[];
  seasonalItems?: Item[];
};

/**
 * Apps Script answers every request with a redirect to a second Google
 * address, which the browser follows by itself. If the web app hasn't been
 * shared with "Anyone", that second page is a Google sign-in page instead —
 * HTML, not JSON — which is why a reply that won't parse gets its own message.
 */
async function ask(init?: RequestInit, query = ''): Promise<DayCounts | Failure> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), GIVE_UP_AFTER_MS);

  let reply: Reply;
  try {
    let response: Response;
    try {
      response = await fetch(SHEET_URL + query, {
        redirect: 'follow',
        ...init,
        signal: controller.signal,
      });
    } catch {
      return failure('No connection to the Google Sheet.');
    }

    if (!response.ok) return failure(`The Google Sheet answered ${response.status}.`);

    try {
      reply = (await response.json()) as Reply;
    } catch {
      return failure(
        "The Google Sheet didn't answer properly — check its web app is shared with “Anyone”.",
      );
    }
  } finally {
    // Only now: the body can stall just as the headers can.
    window.clearTimeout(timer);
  }

  if (!reply.ok) return failure(reply.error ?? 'The Google Sheet refused that.', false);
  return {
    date: reply.date,
    counts: reply.counts,
    sheetUrl: reply.sheetUrl,
    seasonal: reply.seasonal,
    seasonalItems: reply.seasonalItems,
  };
}

function post(body: unknown): Promise<DayCounts | Failure> {
  return ask({
    method: 'POST',
    // text/plain, not application/json: see doPost in apps-script/Code.gs.
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
  });
}

const sheetBackend: Backend = {
  demo: false,

  load(date) {
    const join = SHEET_URL.includes('?') ? '&' : '?';
    return ask({ method: 'GET' }, `${join}date=${encodeURIComponent(date)}`);
  },

  send(batch) {
    return post(batch);
  },

  changeSeasonal(change) {
    return post(change);
  },
};

/* --- The stand-in --------------------------------------------------------- */

const DEMO_KEY = 'cfa-counter:demo-counts';
const DEMO_SEASONAL_KEY = 'cfa-counter:demo-seasonal';

type DemoSeasonal = { on: string[]; items: Item[] };

function readDemoSeasonal(): DemoSeasonal {
  try {
    const saved = JSON.parse(localStorage.getItem(DEMO_SEASONAL_KEY) ?? 'null') as DemoSeasonal;
    if (Array.isArray(saved?.items)) return saved;
  } catch {
    // Fall through to none.
  }
  return { on: [], items: [] };
}

function readDemo(): Record<string, Counts> {
  try {
    return JSON.parse(localStorage.getItem(DEMO_KEY) ?? '{}') as Record<string, Counts>;
  } catch {
    return {};
  }
}

function dayOf(all: Record<string, Counts>, date: string): Counts {
  const out: Counts = {};
  for (const id of ITEM_IDS) out[id] = 0;
  return { ...out, ...all[date] };
}

const seenOps = new Set<string>();

const demoBackend: Backend = {
  demo: true,

  async load(date) {
    const { on, items } = readDemoSeasonal();
    return { date, counts: dayOf(readDemo(), date), seasonal: on, seasonalItems: items };
  },

  async changeSeasonal(change) {
    let { on, items } = readDemoSeasonal();
    if ('seasonal' in change) {
      for (const [id, wanted] of Object.entries(change.seasonal)) {
        on = on.filter((other) => other !== id);
        if (wanted) on.push(id);
      }
    } else if ('addSeasonal' in change) {
      const label = change.addSeasonal.trim();
      const id = `own-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      if (!items.some((item) => item.id === id)) items = [...items, { id, label }];
      if (!on.includes(id)) on = [...on, id];
    } else {
      items = items.filter((item) => item.id !== change.removeSeasonal);
      on = on.filter((id) => id !== change.removeSeasonal);
    }
    try {
      localStorage.setItem(DEMO_SEASONAL_KEY, JSON.stringify({ on, items }));
    } catch {
      // As below: demo mode only.
    }
    return this.load(storeToday());
  },

  async send(batch) {
    const all = readDemo();
    const counts = dayOf(all, batch.date);
    if (!seenOps.has(batch.opId)) {
      seenOps.add(batch.opId);
      for (const [id, change] of Object.entries(batch.deltas)) {
        counts[id] = Math.max(0, (counts[id] ?? 0) + change);
      }
      all[batch.date] = counts;
      try {
        localStorage.setItem(DEMO_KEY, JSON.stringify(all));
      } catch {
        // Storage full or switched off. Demo mode only; the screen still works.
      }
    }
    return { date: batch.date, counts };
  },
};

export const backend: Backend = SHEET_URL ? sheetBackend : demoBackend;
