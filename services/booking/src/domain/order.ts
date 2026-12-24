import { Hold, Order, Rejected } from "./hold";

export type Reason =
  "attendee" | "organizer" | "late_capture" | "issuance_failed";
export type State =
  | "HELD"
  | "EXPIRED"
  | "CANCELLED"
  | "PAYING"
  | "RECONCILING"
  | "PAID"
  | "COMPLETED"
  | "REVOKING"
  | "REFUNDING";
export type Snapshot = Omit<Order, "state" | "starts_at"> &
  Hold & {
    state: State;
    version: number;
    buyer_id: string | null;
    starts_at: string | null;
    captured_cents: number;
    refund_due_cents: number;
    refunded_cents: number;
    reason?: Reason;
    attempt_id?: string;
    ticket_ids?: string[];
    refund_id?: string;
  };
export type Fact =
  | {
      kind: "OrderHeld";
      payload: Hold & Order & { buyer_id: string; starts_at: string };
    }
  | { kind: "OrderExpired"; payload: {} }
  | { kind: "OrderCancelled"; payload: { reason: Reason } }
  | { kind: "PaymentRequested"; payload: { attempt_id: string } }
  | { kind: "PaymentUnknown"; payload: { attempt_id: string } }
  | { kind: "PaymentDeclined"; payload: { attempt_id: string } }
  | {
      kind: "PaymentCaptured";
      payload: { attempt_id: string; amount_cents: number };
    }
  | { kind: "TicketsIssued"; payload: { ticket_ids: string[] } }
  | {
      kind: "CancellationRequested";
      payload: { reason: Reason; refund_due_cents: number };
    }
  | { kind: "RefundRequested"; payload: { refund_id: string } }
  | {
      kind: "PaymentRefunded";
      payload: { refund_id: string; amount_cents: number };
    };
export type Entry = {
  version: number;
  schema_version: number;
  kind: string;
  payload: Record<string, unknown>;
};
function valid(ok: unknown): asserts ok {
  if (!ok) throw new Error("INVALID_ORDER_STREAM");
}
function decode(e: Entry): Fact {
  valid(e.schema_version === 1 || e.schema_version === 2);
  if (e.schema_version === 1) {
    // Early holds had no event date or buyer. Never infer ownership from another source.
    switch (e.kind) {
      case "OrderHeld":
        return {
          kind: e.kind,
          payload: { buyer_id: null, starts_at: null, ...e.payload },
        } as unknown as Fact;
      case "OrderExpired":
        return { kind: e.kind, payload: {} };
      case "OrderCancelled":
        return { kind: e.kind, payload: { reason: "organizer" } };
      default:
        throw Error("UNKNOWN_V1_EVENT");
    }
  }
  return e as Fact;
}
export function evolve(s: Snapshot | undefined, e: Entry): Snapshot {
  valid(e.version === (s?.version ?? 0) + 1);
  const f = decode(e),
    version = e.version;
  if (f.kind === "OrderHeld") {
    const p = f.payload;
    valid(
      !s &&
        p.id &&
        p.event_id &&
        Array.isArray(p.items) &&
        p.items.length &&
        p.items.every(
          (i) =>
            i.ticket_type_id && Number.isInteger(i.quantity) && i.quantity > 0,
        ) &&
        Number.isFinite(Date.parse(p.expires_at)) &&
        Number.isSafeInteger(p.total_cents) &&
        p.total_cents >= 0 &&
        p.currency === "MAD",
    );
    if (e.schema_version === 2)
      valid(
        p.buyer_id &&
          Number.isFinite(Date.parse(p.starts_at)) &&
          p.items.every(
            (i) =>
              Number.isSafeInteger(i.unit_price_cents) &&
              i.unit_price_cents! >= 0,
          ) &&
          p.items.reduce(
            (total, i) => total + i.quantity * i.unit_price_cents!,
            0,
          ) === p.total_cents,
      );
    return {
      ...p,
      state: "HELD",
      version,
      captured_cents: 0,
      refunded_cents: 0,
      refund_due_cents: 0,
    };
  }
  valid(s);
  const next = { ...s, version };
  switch (f.kind) {
    case "OrderExpired":
      valid(s.state === "HELD");
      return { ...next, state: "EXPIRED" };
    case "OrderCancelled":
      valid(
        s.state === "HELD" || (s.state === "REVOKING" && !s.refund_due_cents),
      );
      return { ...next, state: "CANCELLED", reason: f.payload.reason };
    case "PaymentRequested":
      valid(s.state === "HELD" && f.payload.attempt_id);
      return { ...next, state: "PAYING", attempt_id: f.payload.attempt_id };
    case "PaymentUnknown":
    case "PaymentDeclined":
    case "PaymentCaptured":
      valid(
        ["PAYING", "RECONCILING"].includes(s.state) &&
          f.payload.attempt_id === s.attempt_id,
      );
      if (f.kind === "PaymentUnknown") return { ...next, state: "RECONCILING" };
      if (f.kind === "PaymentDeclined") return { ...next, state: "HELD" };
      valid(f.payload.amount_cents === s.total_cents);
      return { ...next, state: "PAID", captured_cents: f.payload.amount_cents };
    case "TicketsIssued":
      valid(
        s.state === "PAID" &&
          f.payload.ticket_ids.length ===
            s.items.reduce((n, i) => n + i.quantity, 0) &&
          new Set(f.payload.ticket_ids).size === f.payload.ticket_ids.length,
      );
      return { ...next, state: "COMPLETED", ticket_ids: f.payload.ticket_ids };
    case "CancellationRequested":
      valid(
        ["PAID", "COMPLETED"].includes(s.state) &&
          Number.isSafeInteger(f.payload.refund_due_cents) &&
          f.payload.refund_due_cents >= 0 &&
          f.payload.refund_due_cents <= s.captured_cents,
      );
      return { ...next, state: "REVOKING", ...f.payload };
    case "RefundRequested":
      valid(
        s.state === "REVOKING" && s.refund_due_cents > 0 && f.payload.refund_id,
      );
      return { ...next, state: "REFUNDING", refund_id: f.payload.refund_id };
    case "PaymentRefunded":
      valid(
        s.state === "REFUNDING" &&
          s.refund_id === f.payload.refund_id &&
          s.refund_due_cents === f.payload.amount_cents,
      );
      return {
        ...next,
        state: "CANCELLED",
        refunded_cents: f.payload.amount_cents,
        refund_due_cents: 0,
      };
    default:
      throw Error("UNKNOWN_ORDER_EVENT");
  }
}
export function replay(stream: Entry[]) {
  let snapshot: Snapshot | undefined;
  for (const e of stream) snapshot = evolve(snapshot, e);
  valid(snapshot);
  return snapshot;
}
export function refund(
  captured: number,
  startsAt: string | null,
  now: number,
  reason: Reason,
) {
  if (reason !== "attendee") return captured;
  if (!startsAt) throw new Rejected(409, "MISSING_START_DATE");
  const hours = (Date.parse(startsAt) - now) / 3600000;
  if (hours <= 0) throw new Rejected(409, "EVENT_STARTED");
  return hours >= 168 ? captured : hours >= 48 ? Math.floor(captured / 2) : 0;
}
export function cancel(s: Snapshot, reason: Reason, now: number): Fact {
  if (s.state === "HELD") {
    if (Date.parse(s.expires_at) <= now)
      return { kind: "OrderExpired", payload: {} };
    return { kind: "OrderCancelled", payload: { reason } };
  }
  if (s.state === "PAID" || s.state === "COMPLETED")
    return {
      kind: "CancellationRequested",
      payload: {
        reason,
        refund_due_cents: refund(s.captured_cents, s.starts_at, now, reason),
      },
    };
  throw new Rejected(409, "CANCELLATION_UNAVAILABLE");
}
