import { cancel } from "../domain/order";
import { record, rebuild, writer, load } from "./journal";
import { Pool, PoolClient } from "pg";
import { Hold, Line, Order, Rejected, normalized } from "../domain/hold";
import { Store, Transaction } from "../ports/store";
export const pool = new Pool({ max: 12, connectionTimeoutMillis: 4000 });
export async function init() {
  await pool.query(`
 CREATE TABLE IF NOT EXISTS quota(
 ticket_type_id uuid PRIMARY KEY,event_id uuid NOT NULL,capacity int NOT NULL CHECK(capacity>0),
 available int NOT NULL CHECK(available BETWEEN 0 AND capacity),price_cents int NOT NULL CHECK(price_cents>=0));
 CREATE TABLE IF NOT EXISTS orders(
 id uuid PRIMARY KEY, request_key text UNIQUE NOT NULL, request jsonb NOT NULL,
 initial_response jsonb NOT NULL,expires_at timestamptz NOT NULL, expired boolean NOT NULL DEFAULT false);
 ALTER TABLE orders ADD COLUMN IF NOT EXISTS buyer_id uuid;
 ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
 CREATE INDEX IF NOT EXISTS orders_event ON orders((request->>'event_id'));
 CREATE INDEX IF NOT EXISTS pending_expiry ON orders(expires_at) WHERE NOT expired;
 CREATE TABLE IF NOT EXISTS order_events(
 order_id uuid REFERENCES orders,version int NOT NULL,kind text NOT NULL,payload jsonb NOT NULL,
 schema_version int NOT NULL DEFAULT 1,occurred_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(order_id,version));
 CREATE TABLE IF NOT EXISTS order_views(id uuid PRIMARY KEY REFERENCES orders ON DELETE CASCADE,
 buyer_id uuid,state text NOT NULL,expires_at timestamptz NOT NULL,data jsonb NOT NULL);
 CREATE INDEX IF NOT EXISTS active_expiry ON order_views(expires_at) WHERE state='HELD';
 CREATE INDEX IF NOT EXISTS projected_event ON order_views((data->>'event_id'));
 CREATE TABLE IF NOT EXISTS booking_intents(order_id uuid REFERENCES orders ON DELETE CASCADE,version int NOT NULL,command jsonb NOT NULL,PRIMARY KEY(order_id,version));
 CREATE TABLE IF NOT EXISTS cancel_requests(buyer_id uuid,request_key uuid,order_id uuid REFERENCES orders ON DELETE CASCADE,response jsonb NOT NULL,PRIMARY KEY(buyer_id,request_key));
 `);
  await replayAll();
}
class PgTransaction implements Transaction {
  constructor(readonly client: PoolClient) {}
  async prior(key: string, request: Hold) {
    await this.client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [key],
    );
    const { rows } = await this.client.query(
      "SELECT initial_response,request=$2::jsonb AS matches FROM orders WHERE request_key=$1",
      [key, request],
    );
    if (rows.length && !rows[0].matches) throw new Rejected(409, "KEY_REUSED");
    return rows[0]?.initial_response as Order | undefined;
  }
  async take(event: string, line: Line) {
    const gate = await this.client.query(
      "SELECT starts_at FROM catalog_state WHERE event_id=$1 AND open AND starts_at>now() FOR SHARE",
      [event],
    );
    if (!gate.rowCount) throw new Rejected(409, "SALES_CLOSED");
    const { rows } = await this.client.query(
      "UPDATE quota SET available=available-$3 WHERE event_id=$1 AND ticket_type_id=$2 AND available >= $3 RETURNING price_cents",
      [event, line.ticket_type_id, line.quantity],
    );
    if (!rows.length) throw new Rejected(409, "UNAVAILABLE");
    return {
      price: rows[0].price_cents as number,
      starts_at: gate.rows[0].starts_at.toISOString() as string,
    };
  }
  async save(key: string, request: Hold, order: Order) {
    await this.client.query(
      "INSERT INTO orders(id,request_key,request,initial_response,expires_at,buyer_id) VALUES($1,$2,$3,$4,$5,$6)",
      [
        order.id,
        key,
        normalized(request),
        order,
        order.expires_at,
        key.split(":")[0],
      ],
    );

    await record(this.client, undefined, {
      kind: "OrderHeld",
      payload: {
        ...request,
        ...order,
        buyer_id: key.split(":")[0],
        starts_at: order.starts_at,
      },
    });
  }
}
export const store = {
  async transaction<T>(work: (tx: PgTransaction) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await writer(c);
      const result = await work(new PgTransaction(c));
      await c.query("COMMIT");
      return result;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  },
};

export async function replayAll() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const counts = await rebuild(c);
    await c.query("COMMIT");
    return counts;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export function cancelOwn(id: string, buyer: string, key: string) {
  return store.transaction(async ({ client: c }) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      "cancel:" + buyer + ":" + key,
    ]);
    const prior = await c.query(
      "SELECT * FROM cancel_requests WHERE buyer_id=$1 AND request_key=$2",
      [buyer, key],
    );
    if (prior.rows.length) {
      if (prior.rows[0].order_id !== id) throw new Rejected(409, "KEY_REUSED");
      return prior.rows[0].response;
    }
    const s = await load(c, id);
    if (s.buyer_id !== buyer) throw new Rejected(404, "NOT_FOUND");
    const decision = cancel(s, "attendee", Date.now());
    const next = await record(c, s, decision);
    if (next.state === "EXPIRED") return null;
    await c.query("INSERT INTO cancel_requests VALUES($1,$2,$3,$4)", [
      buyer,
      key,
      id,
      next,
    ]);
    return next;
  });
}
export function expire(now = new Date(), onlyId?: string) {
  return store.transaction(async ({ client: c }) => {
    const { rows } = await c.query(
      "SELECT o.id FROM orders o JOIN order_views v USING(id) WHERE v.state='HELD' AND v.expires_at<=$1 AND ($2::uuid IS NULL OR o.id=$2) ORDER BY v.expires_at,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED",
      [now, onlyId],
    );
    if (!rows.length) return false;
    const s = await load(c, rows[0].id);
    if (s.state !== "HELD" || Date.parse(s.expires_at) > now.getTime())
      return false;
    await record(c, s, { kind: "OrderExpired", payload: {} });
    return true;
  });
}
