import { intent } from "../application/saga";
import { PoolClient } from "pg";
import { Rejected } from "../domain/hold";
import { Fact, Snapshot, cancel, evolve, replay } from "../domain/order";

// One lock per transaction, shared with other writers and exclusive during rebuild.
export async function writer(c: PoolClient) {
  await c.query("SELECT pg_advisory_xact_lock_shared(734061,1)");
}
export async function load(c: PoolClient, id: string) {
  const locked = await c.query("SELECT id FROM orders WHERE id=$1 FOR UPDATE", [
    id,
  ]);
  if (!locked.rowCount) throw new Rejected(404, "NOT_FOUND");
  const { rows } = await c.query(
    "SELECT version,kind,payload,schema_version FROM order_events WHERE order_id=$1 ORDER BY version",
    [id],
  );
  const order = replay(rows);
  if (order.id !== id) throw Error("STREAM_ID_MISMATCH");
  return order;
}
async function project(c: PoolClient, s: Snapshot) {
  await c.query(
    `INSERT INTO order_views(id,buyer_id,state,expires_at,data) VALUES($1,$2,$3,$4,$5)
 ON CONFLICT(id) DO UPDATE SET buyer_id=excluded.buyer_id,state=excluded.state,expires_at=excluded.expires_at,data=excluded.data`,
    [s.id, s.buyer_id, s.state, s.expires_at, s],
  );
}
export async function record(
  c: PoolClient,
  s: Snapshot | undefined,
  fact: Fact,
) {
  const version = (s?.version ?? 0) + 1;
  const next = evolve(s, { ...fact, version, schema_version: 2 });
  await c.query(
    "INSERT INTO order_events(order_id,version,kind,payload,schema_version) VALUES($1,$2,$3,$4,2)",
    [next.id, version, fact.kind, fact.payload],
  );
  if (next.state === "EXPIRED" || next.state === "CANCELLED") {
    for (const line of next.items) {
      const result = await c.query(
        "UPDATE quota SET available=available+$2 WHERE ticket_type_id=$1 AND event_id=$3",
        [line.ticket_type_id, line.quantity, next.event_id],
      );
      if (!result.rowCount) throw Error("MISSING_QUOTA");
    }
  }
  const command = intent(next, fact);
  if (command)
    await c.query(
      "INSERT INTO booking_intents(order_id,version,command) VALUES($1,$2,$3)",
      [next.id, version, command],
    );
  await project(c, next);
  return next;
}
export async function cancelEvent(c: PoolClient, eventId: string) {
  await writer(c);
  const { rows } = await c.query(
    "SELECT id FROM order_views WHERE data->>'event_id'=$1 AND state IN ('HELD','PAID','COMPLETED') ORDER BY id",
    [eventId],
  );
  for (const row of rows) {
    const s = await load(c, row.id);
    if (["HELD", "PAID", "COMPLETED"].includes(s.state))
      await record(c, s, cancel(s, "organizer", Date.now()));
  }
}
export async function rebuild(c: PoolClient) {
  await c.query("SELECT pg_advisory_xact_lock(734061,1)");
  const { rows } = await c.query(`SELECT o.id,
 jsonb_agg(jsonb_build_object('kind',e.kind,'version',e.version,'payload',e.payload,'schema_version',e.schema_version) ORDER BY e.version) AS stream
 FROM orders o LEFT JOIN order_events e ON o.id=e.order_id GROUP BY o.id`);
  await c.query("DELETE FROM order_views");
  let events = 0;
  for (const { id, stream } of rows) {
    const s = replay(stream);
    if (s.id !== id) throw Error("STREAM_ID_MISMATCH");
    await project(c, s);
    events += stream.length;
  }
  return { orders: rows.length, events };
}
