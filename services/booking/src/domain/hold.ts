export type Line = {
  ticket_type_id: string;
  quantity: number;
  unit_price_cents?: number;
};
export type Hold = { event_id: string; items: Line[] };
export class Rejected extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
export function normalized(hold: Hold): Hold {
  const items = hold.items
    .map(({ ticket_type_id, quantity }) => ({
      ticket_type_id: ticket_type_id.toLowerCase(),
      quantity,
    }))
    .sort((a, b) => a.ticket_type_id.localeCompare(b.ticket_type_id));
  if (new Set(items.map((i) => i.ticket_type_id)).size !== items.length)
    throw new Rejected(422, "DUPLICATE_TARIFF");
  return { event_id: hold.event_id.toLowerCase(), items };
}
export type Order = {
  id: string;
  state: "HELD" | "EXPIRED";
  expires_at: string;
  total_cents: number;
  starts_at: string;
  currency: "MAD";
};
