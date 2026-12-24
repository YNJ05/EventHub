import { connect } from "amqplib";
import { setTimeout as pause } from "node:timers/promises";
import { pool } from "./postgres";
export async function relay() {
  const conn = await connect(process.env.AMQP_URL!);
  conn.on("error", () => console.error("Broker disconnected"));
  conn.on("close", () => process.exit(1));
  const ch = await conn.createConfirmChannel();
  await ch.assertExchange("eventhub", "topic", { durable: true });
  await ch.assertQueue("booking.catalog", {
    durable: true,
    deadLetterExchange: "",
    deadLetterRoutingKey: "booking.catalog.failed",
  });
  await ch.bindQueue("booking.catalog", "eventhub", "catalog.*");
  for (;;) {
    const c = await pool.connect();
    let idle = true;
    try {
      await c.query("BEGIN");
      const { rows } = await c.query(
        "SELECT * FROM outbox ORDER BY seq LIMIT 1 FOR UPDATE SKIP LOCKED",
      );
      if (rows.length) {
        const { seq, message } = rows[0];
        ch.publish(
          "eventhub",
          "catalog." + message.type,
          Buffer.from(JSON.stringify(message)),
          { persistent: true, messageId: message.message_id },
        );
        await ch.waitForConfirms();
        await c.query("DELETE FROM outbox WHERE seq=$1", [seq]);
        idle = false;
      }
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
    if (idle) await pause(250);
  }
}
