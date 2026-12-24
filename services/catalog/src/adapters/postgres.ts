import { Pool } from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { Listing, check, categories } from "../domain/event";
import { Events } from "../ports/events";
const { isUuid, isCatalogMessage } = require("@eventhub/contracts");
export const pool = new Pool({ connectionTimeoutMillis: 4000 });
export async function init() {
  await pool.query(`
 CREATE TABLE IF NOT EXISTS events(id uuid PRIMARY KEY,starts_at timestamptz NOT NULL,data jsonb NOT NULL);
 CREATE INDEX IF NOT EXISTS schedule ON events(starts_at,id);
 CREATE INDEX IF NOT EXISTS discovery ON events((data->>'status'),(data->>'category'),lower(data->>'city'));
 CREATE INDEX IF NOT EXISTS ownership ON events((data->>'organizer_id'));
 CREATE TABLE IF NOT EXISTS outbox(seq bigserial PRIMARY KEY,message jsonb NOT NULL);`);
}
function message(e: Listing) {
  const type =
    e.status === "PUBLISHED"
      ? "EventPublished"
      : e.status === "SUSPENDED"
        ? "EventSuspended"
        : "EventCancelled";
  const payload = {
    event_id: e.id,
    revision: e.revision,
    ...(type === "EventPublished"
      ? {
          organizer_id: e.organizer_id,
          starts_at: e.starts_at,
          tariffs: e.tariffs.map(({ name, ...rest }) => rest),
        }
      : {}),
  };
  const msg = {
    type,
    payload,
    message_id: randomUUID(),
    correlation_id: e.id,
    causation_id: randomUUID(),
    schema_version: 1,
    occurred_at: new Date().toISOString(),
    traceparent:
      "00-" +
      randomBytes(16).toString("hex") +
      "-" +
      randomBytes(8).toString("hex") +
      "-01",
  };
  check(isCatalogMessage(msg), "INVALID_MESSAGE", 500);
  return msg;
}
export const events: Events = {
  async insert(e) {
    await pool.query("INSERT INTO events VALUES($1,$2,$3)", [
      e.id,
      e.starts_at,
      e,
    ]);
    return e;
  },
  async change(id, fn) {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const { rows } = await c.query(
        "SELECT data FROM events WHERE id=$1 FOR UPDATE",
        [id],
      );
      check(rows.length, "NOT_FOUND", 404);
      const e = fn(rows[0].data);
      await c.query("UPDATE events SET starts_at=$2,data=$3 WHERE id=$1", [
        id,
        e.starts_at,
        e,
      ]);
      if (!["DRAFT", "PENDING_REVIEW"].includes(e.status))
        await c.query("INSERT INTO outbox(message) VALUES($1)", [message(e)]);
      await c.query("COMMIT");
      return e;
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  },
  async get(id) {
    const { rows } = await pool.query(
      "SELECT data FROM events WHERE id=$1 AND data->>'status'='PUBLISHED' AND starts_at>now()",
      [id],
    );
    check(rows.length, "NOT_FOUND", 404);
    return rows[0].data;
  },
  async search(f, scope, owner) {
    check(
      Object.entries(f).every(
        ([k, v]) =>
          [
            "category",
            "city",
            "q",
            "from",
            "to",
            "cursor",
            "limit",
            "status",
          ].includes(k) &&
          typeof v === "string" &&
          v.length <= 256,
      ),
      "INVALID_FILTER",
    );
    const args: unknown[] = [],
      where = ["true"];
    function add(value: unknown) {
      args.push(value);
      return "$" + args.length;
    }
    if (scope === "public")
      where.push("data->>'status'='PUBLISHED'", "starts_at>now()");
    if (scope === "mine") where.push("data->>'organizer_id'=" + add(owner));
    if (f.status) where.push("data->>'status'=" + add(f.status));
    if (f.category) {
      check(categories.includes(f.category), "INVALID_CATEGORY");
      where.push("data->>'category'=" + add(f.category));
    }
    if (f.city)
      where.push("lower(data->>'city')=lower(" + add(f.city.trim()) + ")");
    if (f.q)
      where.push(
        "strpos(lower(concat_ws(' ',data->>'title',data->>'description',data->>'venue')),lower(" +
          add(f.q.trim()) +
          "))>0",
      );
    for (const date of [f.from, f.to])
      if (date)
        check(
          /^\d{4}-\d\d-\d\d(T.*(Z|[+-]\d\d:\d\d))?$/.test(date) &&
            Number.isFinite(Date.parse(date)),
          "INVALID_DATE",
        );
    if (f.from && f.to)
      check(Date.parse(f.from) < Date.parse(f.to), "INVALID_RANGE");
    if (f.from) where.push("starts_at >= " + add(new Date(f.from)));
    if (f.to) where.push("starts_at < " + add(new Date(f.to)));
    if (f.cursor) {
      const [date, id] = Buffer.from(f.cursor, "base64url")
        .toString()
        .split("|");
      check(isUuid(id) && Number.isFinite(Date.parse(date)), "INVALID_CURSOR");
      where.push(
        "(starts_at,id)>(" + add(new Date(date)) + "," + add(id) + ")",
      );
    }
    const limit = Number(f.limit ?? 20);
    check(
      Number.isInteger(limit) && limit >= 1 && limit <= 100,
      "INVALID_LIMIT",
    );
    const { rows } = await pool.query(
      "SELECT data FROM events WHERE " +
        where.join(" AND ") +
        " ORDER BY starts_at,id LIMIT " +
        add(limit + 1),
      args,
    );
    const items = rows.slice(0, limit).map((r) => r.data as Listing),
      last = items.at(-1);
    return {
      items,
      next_cursor:
        rows.length > limit && last
          ? Buffer.from(last.starts_at + "|" + last.id).toString("base64url")
          : null,
    };
  },
};

// Reuse the original demo IDs without replacing quotas or undoing moderation.
export async function seed() {
  const demo: Listing = {
    id: "7301382b-042a-4900-a735-b45676036169",
    organizer_id: "00000000-0000-4000-8000-000000000001",
    title: "Gnawa Night",
    venue: "Théâtre Mohammed V",
    city: "Rabat",
    category: "concert",
    description: "Concert de démonstration",
    starts_at: new Date(Date.now() + 45 * 86400000).toISOString(),
    revision: 1,
    status: "PUBLISHED",
    tariffs: [
      {
        ticket_type_id: "0d0e022f-075b-45e3-9672-d7376ae0e830",
        name: "Standard",
        capacity: 5,
        price_cents: 13500,
      },
    ],
  };
  await pool.query(
    `WITH created AS (INSERT INTO events VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id)
 INSERT INTO outbox(message) SELECT $4 FROM created`,
    [demo.id, demo.starts_at, demo, message(demo)],
  );
}
