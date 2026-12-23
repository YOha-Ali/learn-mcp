import { DurableObject } from "cloudflare:workers";

// One person's small, exact state inside one company: a draft order built over
// several tool calls, and a count of recent write calls for the rate limit.
//
// A Durable Object is one named object. Every request for that name reaches
// the SAME object, one at a time, so two calls can never both read a stale
// count. The name always comes from the verified company and user (see
// tenantObjectName in src/tenant.ts), never from anything a tool receives.
//
// The SQL below is synchronous: nothing else can run in this object between
// two statements of one method, so each method is atomic.

export const WRITE_LIMIT = 20; // write calls ...
export const WINDOW_MS = 60_000; // ... per minute, per person
export const DRAFT_MAX_LINES = 50;
export const LINE_MAX_QUANTITY = 1000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // a draft left alone this long is cleared

export type DraftLine = { product_name: string; quantity: number };

export type Draft = {
  draft_id: string;
  customer_email: string | null;
  order_date: string | null;
  ship_city: string | null;
  lines: DraftLine[];
  updated_at: number;
};

export type Limit = { allowed: true } | { allowed: false; retry_after_seconds: number };

export type DraftChange = {
  customer_email?: string;
  order_date?: string;
  ship_city?: string;
  add?: DraftLine[];
  remove?: string[];
};

export type ChangeResult = { ok: true; draft: Draft } | { ok: false; error: string };

// The rate-limit decision, kept apart from storage so it can be tested with any
// clock. `hits` are the times (ms) of the calls inside the window, oldest first.
export function decide(hits: number[], now: number, limit = WRITE_LIMIT, windowMs = WINDOW_MS): Limit {
  const inside = hits.filter((t) => t > now - windowMs);
  if (inside.length < limit) return { allowed: true };
  // The oldest call in the window leaves it first. Round up, so a retry after
  // this many seconds always passes.
  return { allowed: false, retry_after_seconds: Math.max(1, Math.ceil((inside[0] + windowMs - now) / 1000)) };
}

export class UserState extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Runs each time the object wakes up. Creating a table that already exists
    // does nothing, so this is safe on every start. It is synchronous, so no
    // request can reach the object before the tables exist.
    {
      this.ctx.storage.sql.exec(`
        create table if not exists draft (
          id integer primary key check (id = 1),
          draft_id text not null,
          customer_email text,
          order_date text,
          ship_city text,
          updated_at integer not null
        );
        create table if not exists draft_line (
          product_name text primary key,
          quantity integer not null check (quantity between 1 and ${LINE_MAX_QUANTITY})
        );
        create table if not exists write_hit (at integer not null);
      `);
    }
  }

  // ---- rate limit -------------------------------------------------------

  // Counts one write call, or says how long to wait. Exact: this object is the
  // only place the count lives, and it handles one call at a time.
  takeWrite(): Limit {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    sql.exec("delete from write_hit where at <= ?", now - WINDOW_MS);
    const hits = sql.exec("select at from write_hit order by at").toArray().map((r) => Number(r.at));
    const verdict = decide(hits, now);
    if (verdict.allowed) sql.exec("insert into write_hit (at) values (?)", now);
    return verdict;
  }

  // ---- the draft order --------------------------------------------------

  private read(): Draft | null {
    const sql = this.ctx.storage.sql;
    const head = sql.exec("select * from draft where id = 1").toArray()[0];
    if (!head) return null;
    const lines = sql
      .exec("select product_name, quantity from draft_line order by rowid")
      .toArray()
      .map((r) => ({ product_name: String(r.product_name), quantity: Number(r.quantity) }));
    return {
      draft_id: String(head.draft_id),
      customer_email: head.customer_email === null ? null : String(head.customer_email),
      order_date: head.order_date === null ? null : String(head.order_date),
      ship_city: head.ship_city === null ? null : String(head.ship_city),
      lines,
      updated_at: Number(head.updated_at),
    };
  }

  getDraft(): Draft | null {
    return this.read();
  }

  // Adds products (quantities are added to a line that already exists), removes
  // products, and sets the customer, date and city. All or nothing.
  async changeDraft(change: DraftChange): Promise<ChangeResult> {
    const sql = this.ctx.storage.sql;
    const current = this.read();
    const lines = new Map((current?.lines ?? []).map((l) => [l.product_name, l.quantity]));

    for (const name of change.remove ?? []) lines.delete(name);
    for (const item of change.add ?? []) {
      const total = (lines.get(item.product_name) ?? 0) + item.quantity;
      if (total > LINE_MAX_QUANTITY) {
        return { ok: false, error: `${item.product_name} would be ${total} units. The most on one line is ${LINE_MAX_QUANTITY}.` };
      }
      lines.set(item.product_name, total);
    }
    if (lines.size > DRAFT_MAX_LINES) {
      return { ok: false, error: `A draft can hold at most ${DRAFT_MAX_LINES} products. Remove some, or submit this one first.` };
    }

    const now = Date.now();
    const draftId = current?.draft_id ?? crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    const pick = <T>(next: T | undefined, old: T | null | undefined): T | null => (next !== undefined ? next : (old ?? null));

    sql.exec(
      `insert into draft (id, draft_id, customer_email, order_date, ship_city, updated_at)
       values (1, ?, ?, ?, ?, ?)
       on conflict (id) do update set customer_email = excluded.customer_email,
         order_date = excluded.order_date, ship_city = excluded.ship_city, updated_at = excluded.updated_at`,
      draftId,
      pick(change.customer_email, current?.customer_email),
      pick(change.order_date, current?.order_date),
      pick(change.ship_city, current?.ship_city),
      now,
    );
    sql.exec("delete from draft_line");
    for (const [product_name, quantity] of lines) {
      sql.exec("insert into draft_line (product_name, quantity) values (?, ?)", product_name, quantity);
    }

    // An alarm clears a draft that is left alone for a day. Setting it again
    // moves it back, so a draft that is still in use is never cleared.
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return { ok: true, draft: this.read() as Draft };
  }

  // Clears the draft. With a draft id, it clears only that draft: a submit that
  // finishes late cannot wipe a newer draft the person started in the meantime.
  clearDraft(draftId?: string): { cleared: boolean } {
    const current = this.read();
    if (!current) return { cleared: false };
    if (draftId !== undefined && current.draft_id !== draftId) return { cleared: false };
    this.ctx.storage.sql.exec("delete from draft_line");
    this.ctx.storage.sql.exec("delete from draft");
    return { cleared: true };
  }

  // ---- clean-up ---------------------------------------------------------

  // Cloudflare calls this when the alarm time comes, waking the object if it
  // was asleep. With no requests the object is simply not running (and costs
  // nothing); its storage stays, and this alarm is what wakes it.
  async alarm(): Promise<void> {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    sql.exec("delete from write_hit where at <= ?", now - WINDOW_MS);
    const draft = this.read();
    if (!draft) return;
    const dueAt = draft.updated_at + DRAFT_TTL_MS;
    if (dueAt <= now) {
      this.clearDraft();
    } else {
      // The draft was touched after this alarm was set: wait for the new time.
      await this.ctx.storage.setAlarm(dueAt);
    }
  }
}
