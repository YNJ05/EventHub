import { Snapshot, Fact, cancel } from "../domain/order";
import { Rejected } from "../domain/hold";

// Pure decisions for the future Payment and Ticketing adapters.
export function startPayment(
  order: Snapshot,
  attempt_id: string,
  now: number,
): Fact {
  if (order.state !== "HELD" || Date.parse(order.expires_at) <= now)
    throw new Rejected(409, "NOT_PAYABLE");
  return { kind: "PaymentRequested", payload: { attempt_id } };
}
export function outcome(
  order: Snapshot,
  result: "unknown" | "declined" | "captured",
  attempt_id: string,
  amount: number,
  now: number,
  closed = false,
): Fact[] {
  if (
    !["PAYING", "RECONCILING"].includes(order.state) ||
    order.attempt_id !== attempt_id
  )
    return [];
  if (result === "unknown")
    return order.state === "RECONCILING"
      ? []
      : [{ kind: "PaymentUnknown", payload: { attempt_id } }];
  if (result === "declined") {
    const facts: Fact[] = [
      { kind: "PaymentDeclined", payload: { attempt_id } },
    ];
    if (closed || now >= Date.parse(order.expires_at))
      facts.push(cancel({ ...order, state: "HELD" }, "organizer", now));
    return facts;
  }
  if (amount !== order.total_cents) throw new Rejected(409, "AMOUNT_MISMATCH");
  const facts: Fact[] = [
    { kind: "PaymentCaptured", payload: { attempt_id, amount_cents: amount } },
  ];
  if (closed || now >= Date.parse(order.expires_at)) {
    facts.push(
      cancel(
        { ...order, state: "PAID", captured_cents: amount },
        closed ? "organizer" : "late_capture",
        now,
      ),
    );
  }
  return facts;
}
export function afterRevocation(order: Snapshot, refund_id: string): Fact {
  if (order.state !== "REVOKING" || !order.reason)
    throw new Rejected(409, "NOT_REVOKING");
  return order.refund_due_cents
    ? { kind: "RefundRequested", payload: { refund_id } }
    : { kind: "OrderCancelled", payload: { reason: order.reason } };
}

// Persist intentions only. A replay must never invoke this function or a provider.
export function intent(s: Snapshot, f: Fact) {
  const order_id = s.id;
  switch (f.kind) {
    case "PaymentRequested":
      return {
        type: "ChargeRequested",
        payload: {
          order_id,
          attempt_id: s.attempt_id,
          amount_cents: s.total_cents,
          currency: s.currency,
          payment_ref: s.attempt_id,
        },
      };
    case "CancellationRequested":
      return { type: "RevokeTickets", payload: { order_id, reason: s.reason } };
    case "RefundRequested":
      return {
        type: "RefundRequested",
        payload: {
          order_id,
          refund_id: s.refund_id,
          attempt_id: s.attempt_id,
          amount_cents: s.refund_due_cents,
          currency: s.currency,
        },
      };
  }
}
