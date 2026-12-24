import { cancelEvent } from "./journal";
import { connect } from "amqplib";
import { setTimeout as pause } from "node:timers/promises";
import { pool } from "./postgres";
const { isCatalogMessage } = require("@eventhub/contracts");
type Snapshot = {
  event_id: string;
  revision: number;
  starts_at?: string;
  tariffs?: { ticket_type_id: string; capacity: number; price_cents: number }[];
};
async function apply(type: string, p: Snapshot) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    // A higher revision supersedes both redeliveries and delayed snapshots.
    const accepted = await c.query(
      `INSERT INTO catalog_state(event_id,revision,open,starts_at) VALUES($1,$2,$3,$4)
 ON CONFLICT(event_id) DO UPDATE SET revision=excluded.revision,open=excluded.open,starts_at=excluded.starts_at
 WHERE catalog_state.revision<excluded.revision RETURNING event_id`,
      [p.event_id, p.revision, type === "EventPublished", p.starts_at],
    );
    if (accepted.rowCount)
      for (const t of p.tariffs ?? []) {
        await c.query(
          "INSERT INTO quota(ticket_type_id,event_id,capacity,available,price_cents) VALUES($1,$2,$3,$3,$4) ON CONFLICT DO NOTHING",
          [t.ticket_type_id, p.event_id, t.capacity, t.price_cents],
        );
      }

    if (accepted.rowCount && type === "EventCancelled") {
      await cancelEvent(c, p.event_id);
    }
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export async function consume() {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS catalog_state(event_id uuid PRIMARY KEY,revision int NOT NULL,open boolean NOT NULL,starts_at timestamptz)",
  );
  const conn = await connect(process.env.AMQP_URL!);
  conn.on("error", () => console.error("Broker disconnected"));
  conn.on("close", () => process.exit(1));
  const ch = await conn.createChannel();
  await ch.assertExchange("eventhub", "topic", { durable: true });
  await ch.assertQueue("booking.catalog", {
    durable: true,
    deadLetterExchange: "",
    deadLetterRoutingKey: "booking.catalog.failed",
  });
  await ch.assertQueue("booking.catalog.failed", { durable: true });
  await ch.bindQueue("booking.catalog", "eventhub", "catalog.*");
  await ch.prefetch(1);
  await ch.consume("booking.catalog", async (msg) => {
    if (!msg) return;
    for (let n = 0; n < 4; n++)
      try {
        const e = JSON.parse(msg.content.toString());
        if (
          !isCatalogMessage(e) ||
          !["EventPublished", "EventSuspended", "EventCancelled"].includes(
            e.type,
          )
        )
          break;
        await apply(e.type, e.payload);
        ch.ack(msg);
        return;
      } catch {
        await pause(150 * 2 ** n);
      }
    console.error("Catalog delivery failed", msg.properties.messageId);
    ch.nack(msg, false, false);
  });
}
