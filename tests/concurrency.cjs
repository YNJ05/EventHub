const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Pool } = require("pg");
const db = new Pool();
const event = randomUUID(),
  type = randomUUID();
const url =
  (process.env.BASE_URL || "http://localhost:8082") + "/api/v1/orders";

if (process.env.AUTH_MODE !== "local")
  throw Error("Integration tests require AUTH_MODE=local");
const profiles = new Pool({
  host: "accounts-db",
  database: "accounts",
  user: "accounts",
  password: process.env.ACCOUNTS_DB_PASSWORD,
});
async function call(path, status, token, body, method = body ? "POST" : "GET") {
  const res = await fetch(url.replace(/orders$/, "") + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  assert.equal(
    res.status,
    status,
    path + " " + res.status + " " + (data.code || ""),
  );
  return data;
}
async function signup() {
  const body = { email: randomUUID() + "@example.org", password: randomUUID() };
  await call("auth/register", 201, null, body);
  const { access_token, user } = await call("auth/login", 200, null, body);
  assert.equal(user.role, "attendee");
  return { token: access_token, id: user.id };
}
let second;
let adminId;
async function identity() {
  const a = await signup();
  second = await signup();
  adminId = second.id;
  headers.authorization = "Bearer " + a.token;
  await call("me", 401, "eventhub-local-demo");
  await call("me", 401, a.token.slice(0, -6) + "aaaaaa");
  await call("me", 422, a.token, { role: "administrator" }, "PATCH");
  assert.equal(
    (await call("me", 200, a.token, { display_name: "Salma" }, "PATCH"))
      .display_name,
    "Salma",
  );
  await call("admin/users", 403, a.token);
  await profiles.query("UPDATE profiles SET role='administrator' WHERE id=$1", [
    adminId,
  ]);
  const path = "admin/users/" + a.id + "/";
  await call("admin/users", 200, second.token);
  await call(path + "block", 200, second.token, {});
  await call("me", 403, a.token);
  await call(path + "unblock", 200, second.token, {});
  await call(path + "role", 422, second.token, { role: "administrator" });
  await call(path + "role", 200, second.token, { role: "organizer" });
  await catalogScenario(a, second);
  await call("orders", 403, a.token, {});
  await call(path + "role", 200, second.token, { role: "attendee" });
  await profiles.query("UPDATE profiles SET role='attendee' WHERE id=$1", [
    adminId,
  ]);
  console.log("OK Supabase, JWT, profil, RBAC, blocage et déblocage");
}

const headers = {
  authorization: "",
  "content-type": "application/json",
};
const line = { ticket_type_id: type, quantity: 1 };
async function post(key = randomUUID(), items = [line]) {
  const res = await fetch(url, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": key },
    body: JSON.stringify({ event_id: event, items }),
  });
  return { status: res.status, data: await res.json(), key };
}
async function run() {
  await identity();
  await db.query(
    "INSERT INTO catalog_state VALUES ($1,1,true,now()+interval '1 day')",
    [event],
  );
  await db.query("INSERT INTO quota VALUES ($1,$2,5,5,13500)", [type, event]);
  assert.equal((await fetch(url + "/" + randomUUID())).status, 401);
  assert.equal((await post(randomUUID(), [line, line])).status, 422);
  const results = await Promise.all(Array.from({ length: 50 }, () => post()));
  const wins = results.filter((r) => r.status === 201);
  assert.equal(wins.length, 5);
  assert.equal(
    results.filter((r) => r.status === 409 && r.data.code === "UNAVAILABLE")
      .length,
    45,
  );
  const first = wins[0];
  await call("orders/" + first.data.id, 404, second.token);

  const cross = await fetch(url, {
    method: "POST",
    headers: {
      ...headers,
      authorization: "Bearer " + second.token,
      "Idempotency-Key": first.key,
    },
    body: JSON.stringify({ event_id: event, items: [line] }),
  });
  assert.equal(cross.status, 409);
  console.log("OK isolation des commandes et des clés");

  assert.deepEqual(await post(first.key), first);
  assert.equal(
    (await post(first.key, [{ ...line, quantity: 2 }])).data.code,
    "KEY_REUSED",
  );
  const stock = async () =>
    (
      await db.query("SELECT available FROM quota WHERE ticket_type_id=$1", [
        type,
      ])
    ).rows[0].available;
  assert.equal(await stock(), 0);
  console.log("OK 5 succès, 45 conflits, stock nul, idempotence");

  const {
    pool,
    expire,
    replayAll,
  } = require("../dist/services/booking/src/adapters/postgres");
  try {
    const at = new Date(first.data.expires_at);
    await Promise.all([expire(at, first.data.id), expire(at, first.data.id)]);
    assert.equal(await stock(), 1);
    const read = await fetch(url + "/" + first.data.id, { headers });
    assert.equal((await read.json()).state, "EXPIRED");
    const journal = await db.query(
      "SELECT kind FROM order_events WHERE order_id=$1 ORDER BY version",
      [first.data.id],
    );
    assert.deepEqual(
      journal.rows.map((x) => x.kind),
      ["OrderHeld", "OrderExpired"],
    );

    console.log("OK expiration, restitution et journal");
    const cancelOrder = async (id, key, auth = headers.authorization) => {
      const res = await fetch(url + "/" + id + "/cancel", {
        method: "POST",
        headers: { ...headers, authorization: auth, "idempotency-key": key },
        body: "{}",
      });
      return { status: res.status, data: await res.json() };
    };
    const id = wins[1].data.id,
      key = randomUUID();
    assert.equal(
      (await cancelOrder(id, key, "Bearer " + second.token)).status,
      404,
    );
    const attempts = await Promise.all(
      Array.from({ length: 6 }, () => cancelOrder(id, key)),
    );
    for (const result of attempts) {
      assert.deepEqual(result, attempts[0]);
      assert.equal(result.status, 202);
    }
    assert.equal(attempts[0].data.state, "CANCELLED");
    assert.equal(attempts[0].data.refund_due_cents, 0);
    assert.equal((await cancelOrder(id, randomUUID())).status, 409);
    assert.equal(
      (await cancelOrder(wins[2].data.id, key)).data.code,
      "KEY_REUSED",
    );
    assert.equal(await stock(), 2);
    const history = await fetch(url + "/" + id + "/history", { headers });
    assert.deepEqual(
      (await history.json()).map((e) => [e.kind, e.version, e.schema_version]),
      [
        ["OrderHeld", 1, 2],
        ["OrderCancelled", 2, 2],
      ],
    );
    assert.equal((await cancelOrder(first.data.id, randomUUID())).status, 409);
    const race = wins[2].data;
    const [r] = await Promise.all([
      cancelOrder(race.id, randomUUID()),
      expire(new Date(race.expires_at), race.id),
    ]);
    assert.ok([202, 409].includes(r.status));
    assert.equal(await stock(), 3);
    console.log(
      "OK annulations concurrentes, isolation, historique, course expiration",
    );

    // Simulate provider callbacks inside the isolated fixture, never through a public endpoint.
    const { store } = require("../dist/services/booking/src/adapters/postgres");
    const {
      load,
      record,
    } = require("../dist/services/booking/src/adapters/journal");
    const {
      startPayment,
      outcome,
      afterRevocation,
    } = require("../dist/services/booking/src/application/saga");
    const sagaId = wins[3].data.id,
      attempt = randomUUID();
    await store.transaction(async ({ client: c }) => {
      const original = await load(c, sagaId);
      let s = await record(
        c,
        original,
        startPayment(original, attempt, Date.now()),
      );
      for (const fact of outcome(
        s,
        "captured",
        attempt,
        s.total_cents,
        Date.now(),
      ))
        s = await record(c, s, fact);
      await record(c, s, {
        kind: "TicketsIssued",
        payload: { ticket_ids: [randomUUID()] },
      });
    });
    const requested = await cancelOrder(sagaId, randomUUID());
    assert.equal(requested.data.state, "REVOKING");
    assert.equal(requested.data.refunded_cents, 0);
    assert.equal(requested.data.refund_due_cents, 0); // Event is tomorrow.
    const intentCount = async () =>
      Number(
        (
          await db.query(
            "SELECT count(*) FROM booking_intents WHERE order_id=$1",
            [sagaId],
          )
        ).rows[0].count,
      );
    assert.equal(await intentCount(), 2);
    const snapshot = async () =>
      (
        await db.query(
          "SELECT data FROM order_views WHERE data->>'event_id'=$1 ORDER BY id",
          [event],
        )
      ).rows;
    const before = await snapshot();
    assert.equal(before.length, 5);
    const count = async () =>
      (await db.query("SELECT count(*) FROM order_events")).rows[0].count;
    const initialCount = await count();
    await db.query("DELETE FROM order_views WHERE id=$1", [id]);
    assert.equal((await snapshot()).length, 4);
    for (let i = 0; i < 2; i++) {
      const counts = await replayAll();
      assert.deepEqual(await snapshot(), before);
      assert.equal(await count(), initialCount);
      assert.equal(await intentCount(), 2);
      assert.equal(await stock(), 3);
      console.log("OK replay", counts);
    }
    await store.transaction(async ({ client: c }) => {
      const revoke = await load(c, sagaId);
      await record(c, revoke, afterRevocation(revoke, randomUUID()));
    });
    assert.equal(await stock(), 4);
    console.log("OK saga simulée et replay sans duplication des intentions");
  } finally {
    await pool.end();
  }
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (adminId)
      await profiles.query("UPDATE profiles SET role='attendee' WHERE id=$1", [
        adminId,
      ]);
    await profiles.end();
    await db.query(
      "DELETE FROM order_events WHERE order_id IN (SELECT id FROM orders WHERE request->>'event_id'=$1)",
      [event],
    );
    await db.query("DELETE FROM orders WHERE request->>'event_id'=$1", [event]);
    await db.query("DELETE FROM quota WHERE ticket_type_id=$1", [type]);
    await db.query("DELETE FROM catalog_state WHERE event_id=$1", [event]);
    await db.end();
  });

async function catalogScenario(owner, admin) {
  const attendee = await signup();
  const title = "Atlas " + randomUUID();
  const body = {
    title,
    venue: "Parc",
    city: "Rabat",
    category: "concert",
    starts_at: new Date(Date.now() + 86400000 * 12).toISOString(),
    tariffs: [
      { name: "Standard", capacity: 2, price_cents: 12000 },
      { name: "VIP", capacity: 1, price_cents: 28000 },
    ],
  };
  await call("events", 403, attendee.token, body);
  const event = await call("events", 201, owner.token, body);
  const path = "events/" + event.id,
    adminPath = "admin/" + path;
  const asAdmin = (action) =>
    call(adminPath + "/" + action, 200, admin.token, {});
  const publish = () => call(path + "/publish", 200, owner.token, {});
  const search =
    "events?category=concert&city=rabat&q=" +
    encodeURIComponent(title) +
    "&from=" +
    new Date().toISOString().slice(0, 10);
  await call(path, 404);
  await call(adminPath + "/approve", 409, admin.token, {});
  await call("admin/users/" + attendee.id + "/role", 200, admin.token, {
    role: "organizer",
  });
  await call(path, 403, attendee.token, { title: "Other" }, "PATCH");
  await call("admin/users/" + attendee.id + "/role", 200, admin.token, {
    role: "attendee",
  });
  assert.equal(
    (await call(path, 200, owner.token, { venue: "Mohammed V" }, "PATCH"))
      .venue,
    "Mohammed V",
  );
  assert.equal((await publish()).status, "PENDING_REVIEW");
  assert.equal((await call(search, 200)).items.length, 0);
  await call(adminPath + "/approve", 403, owner.token, {});
  await asAdmin("approve");
  assert.equal((await call(search, 200)).items[0].id, event.id);
  assert.equal(
    (await call(search.replace("rabat", "tanger"), 200)).items.length,
    0,
  );
  await call(path, 409, owner.token, { city: "Fès" }, "PATCH");
  async function synced(revision) {
    for (let i = 0; i < 60; i++) {
      const { rows } = await db.query(
        "SELECT revision FROM catalog_state WHERE event_id=$1",
        [event.id],
      );
      if (rows[0]?.revision === revision) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw Error("Missing catalog projection " + revision);
  }
  async function book(quantity, status) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + attendee.token,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({
        event_id: event.id,
        items: [{ ticket_type_id: event.tariffs[0].ticket_type_id, quantity }],
      }),
    });
    assert.equal(response.status, status);
    return response.json();
  }
  await synced(4);
  assert.equal((await book(1, 201)).total_cents, 12000);
  await asAdmin("suspend");
  await synced(5);
  await call(path, 404);
  assert.equal((await book(1, 409)).code, "SALES_CLOSED");
  await asAdmin("approve");
  await synced(6);
  assert.equal((await book(2, 409)).code, "UNAVAILABLE");
  const reserved = await book(1, 201);
  const availability = await call(path + "/availability", 200);
  assert.equal(
    availability.tariffs.find(
      (t) => t.ticket_type_id === event.tariffs[0].ticket_type_id,
    ).available,
    0,
  );
  await call(path + "/cancel", 200, owner.token, {});
  await synced(7);
  assert.equal(
    (await call("orders/" + reserved.id, 200, attendee.token)).state,
    "CANCELLED",
  );
  await call(path, 404);
  await call(adminPath + "/approve", 409, admin.token, {});
  const draft = await call("events", 201, owner.token, body);
  assert.equal(
    (
      await call(
        "admin/events/" + draft.id,
        200,
        admin.token,
        undefined,
        "DELETE",
      )
    ).status,
    "REMOVED",
  );
  console.log(
    "OK catalogue, droits, recherche, publication, suspension, reprise sans survente, annulation et retrait",
  );
}
