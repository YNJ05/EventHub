const test = require("node:test");
const assert = require("node:assert/strict");
const { reserve } = require("../dist/services/booking/src/application/reserve");
const { normalized } = require("../dist/services/booking/src/domain/hold");
const line = { ticket_type_id: "a", quantity: 2 };
const input = { event_id: "e", items: [line] };
test("refuse deux fois le même tarif", () =>
  assert.throws(
    () => normalized({ ...input, items: [line, line] }),
    /DUPLICATE_TARIFF/,
  ));
test("prix serveur et échéance", async () => {
  const store = {
    transaction: (fn) =>
      fn({
        prior: async () => null,
        take: async () => ({ price: 13500, starts_at: "2030-01-01T00:00:00Z" }),
        save: async () => {},
      }),
  };
  const result = await reserve(
    store,
    "key",
    input,
    600,
    () => "id",
    () => 0,
  );
  assert.equal(result.total_cents, 27000);
  assert.equal(result.expires_at, "1970-01-01T00:10:00.000Z");
});
test("une reprise ne touche pas au stock", async () => {
  const prior = { id: "old" };
  const store = { transaction: (fn) => fn({ prior: async () => prior }) };
  assert.equal(await reserve(store, "key", input, 600), prior);
});
const {
  Accounts,
} = require("../dist/services/accounts/src/application/accounts");
const principal = { issuer: "local", subject: "test", email: "a@example.org" };
function mockAccounts(role, blocked = false) {
  return new Accounts(
    { verify: async () => principal },
    { resolve: async () => ({ id: "test", role, blocked }) },
  );
}
test("le profil ne permet aucune élévation de privilèges", async () => {
  await assert.rejects(
    mockAccounts("attendee").edit("token", {
      display_name: "a",
      role: "administrator",
    }),
    /DISPLAY_NAME_ONLY/,
  );
});
test("un administrateur ne peut pas se bloquer", async () => {
  await assert.rejects(
    mockAccounts("administrator").moderate("token", "test", "block"),
    /SELF_MODERATION/,
  );
});
test("blocage prioritaire sur le rôle", async () => {
  await assert.rejects(
    mockAccounts("administrator", true).list("token"),
    /BLOCKED/,
  );
});
const {
  details,
  transition,
} = require("../dist/services/catalog/src/domain/event");
const inputEvent = {
  title: "Festival",
  venue: "Parc",
  city: "Rabat",
  starts_at: "2030-01-01T12:00:00Z",
  category: "concert",
  tariffs: [{ name: "Standard", capacity: 10, price_cents: 5000 }],
};
const organizer = { id: "a", role: "organizer" };
const listing = { ...inputEvent, status: "DRAFT", organizer_id: "a" };
test("les tarifs doivent être distincts, positifs et entiers", () => {
  for (const patch of [
    { capacity: 0 },
    { capacity: 1.1 },
    { price_cents: -1 },
  ]) {
    assert.throws(() =>
      details(
        { ...inputEvent, tariffs: [{ ...inputEvent.tariffs[0], ...patch }] },
        () => "id",
        0,
      ),
    );
  }
  assert.throws(
    () =>
      details(
        {
          ...inputEvent,
          tariffs: [...inputEvent.tariffs, ...inputEvent.tariffs],
        },
        () => "id",
        0,
      ),
    /DUPLICATE_TARIFF/,
  );
});
test("date, catégorie et propriétés protégées", () => {
  for (const patch of [
    { category: "autre" },
    { starts_at: "2030-02-30T00:00:00Z" },
    { status: "PUBLISHED" },
  ])
    assert.throws(() => details({ ...inputEvent, ...patch }, () => "id", 0));
});
test("seul le propriétaire soumet et seul un administrateur approuve", () => {
  assert.equal(transition(listing, "publish", organizer, 0), "PENDING_REVIEW");
  assert.throws(
    () => transition(listing, "publish", { ...organizer, id: "b" }, 0),
    /NOT_OWNER/,
  );
  assert.throws(
    () => transition(listing, "approve", organizer, 0),
    /FORBIDDEN/,
  );
  assert.equal(
    transition({ ...listing, status: "PENDING_REVIEW" }, "edit", organizer, 0),
    "DRAFT",
  );
  assert.throws(
    () => transition({ ...listing, status: "PUBLISHED" }, "edit", organizer, 0),
    /INVALID_TRANSITION/,
  );
});
const {
  evolve,
  replay,
  refund,
  cancel,
} = require("../dist/services/booking/src/domain/order");
const {
  startPayment,
  outcome,
  afterRevocation,
} = require("../dist/services/booking/src/application/saga");
const held = {
  version: 1,
  schema_version: 2,
  kind: "OrderHeld",
  payload: {
    id: "order",
    event_id: "event",
    buyer_id: "buyer",
    items: [{ ticket_type_id: "standard", quantity: 1, unit_price_cents: 101 }],
    state: "HELD",
    currency: "MAD",
    total_cents: 101,
    starts_at: "2030-03-10T12:00:00Z",
    expires_at: "2030-01-01T12:00:00Z",
  },
};
const apply = (s, f) =>
  evolve(s, { ...f, version: s.version + 1, schema_version: 2 });
const current = replay([held]);
const paying = apply(current, startPayment(current, "A", 0));
test("v1 reste lisible, versions inconnues et trous rejetés", () => {
  const { buyer_id, starts_at, ...old } = held.payload;
  const v1 = { ...held, schema_version: 1, payload: old };
  assert.equal(replay([v1]).buyer_id, null);
  assert.equal(
    replay([
      v1,
      { version: 2, schema_version: 1, kind: "OrderCancelled", payload: {} },
    ]).state,
    "CANCELLED",
  );
  for (const entry of [
    { ...held, schema_version: 3 },
    { ...held, version: 2 },
    { ...held, kind: "Unknown" },
  ])
    assert.throws(() => replay([entry]));
  assert.throws(() => replay([held, held]));
});
test("remboursement en centimes et seuils exacts en UTC", () => {
  const at = Date.parse(current.starts_at);
  const quote = (ms) => refund(101, current.starts_at, at - ms, "attendee");
  assert.equal(quote(168 * 3600000), 101);
  assert.equal(quote(168 * 3600000 - 1), 50);
  assert.equal(quote(48 * 3600000), 50);
  assert.equal(quote(48 * 3600000 - 1), 0);
  assert.throws(() => quote(0), /EVENT_STARTED/);
  assert.equal(refund(101, current.starts_at, at, "organizer"), 101);
});
test("une retenue non payée ne génère aucun remboursement", () => {
  const end = apply(current, cancel(current, "attendee", 0));
  assert.equal(end.refund_due_cents, 0);
  assert.throws(() => cancel(end, "attendee", 0));
  assert.throws(() =>
    startPayment(current, "A", Date.parse(current.expires_at)),
  );
});
test("la saga refuse une nouvelle charge avant réconciliation", () => {
  const pending = outcome(paying, "unknown", "A", 0, 0).reduce(apply, paying);
  assert.equal(pending.state, "RECONCILING");
  assert.throws(() => startPayment(pending, "B", 0));
  assert.deepEqual(outcome(pending, "captured", "B", 101, 0), []);
  assert.throws(
    () => outcome(pending, "captured", "A", 102, 0),
    /AMOUNT_MISMATCH/,
  );
  assert.equal(
    outcome(pending, "declined", "A", 0, 0).reduce(apply, pending).state,
    "HELD",
  );
  const late = outcome(
    pending,
    "captured",
    "A",
    101,
    Date.parse(current.expires_at),
  ).reduce(apply, pending);
  assert.equal(late.refund_due_cents, 101);
  assert.equal(late.state, "REVOKING");
});
test("paiement et remboursement simulés, la révocation précède la demande", () => {
  const paid = outcome(paying, "captured", "A", 101, 0).reduce(apply, paying);
  const done = apply(paid, {
    kind: "TicketsIssued",
    payload: { ticket_ids: ["t"] },
  });
  const revoke = apply(
    done,
    cancel(done, "attendee", Date.parse(current.starts_at) - 3 * 86400000),
  );
  const requested = apply(revoke, afterRevocation(revoke, "r"));
  assert.equal(requested.refund_due_cents, 50);
  assert.equal(requested.refunded_cents, 0);
  assert.throws(() =>
    apply(requested, {
      kind: "PaymentRefunded",
      payload: { refund_id: "wrong", amount_cents: 50 },
    }),
  );
  const result = apply(requested, {
    kind: "PaymentRefunded",
    payload: { refund_id: "r", amount_cents: 50 },
  });
  assert.equal(result.refunded_cents, 50);
  assert.equal(result.state, "CANCELLED");
});
test("écart entre total et tarifs figés refusé au replay", () => {
  assert.throws(
    () => replay([{ ...held, payload: { ...held.payload, total_cents: 102 } }]),
    /INVALID_ORDER_STREAM/,
  );
});
test("annulation organisateur après capture : compensation intégrale", () => {
  const closed = outcome(paying, "captured", "A", 101, 0, true).reduce(
    apply,
    paying,
  );
  assert.equal(closed.reason, "organizer");
  assert.equal(closed.refund_due_cents, 101);
  assert.equal(closed.refunded_cents, 0);
});
