import { Hold, Order, normalized } from "../domain/hold";
import { Store } from "../ports/store";
export function reserve(
  store: Store,
  key: string,
  input: Hold,
  ttl: number,
  newId: () => string,
  now: () => number,
) {
  const request = normalized(input);
  return store.transaction(async (tx) => {
    const previous = await tx.prior(key, request);
    if (previous) return previous;
    let total = 0;
    let starts_at = "";
    for (const line of request.items) {
      const quote = await tx.take(request.event_id, line);
      line.unit_price_cents = quote.price;
      total += line.quantity * quote.price;
      starts_at = quote.starts_at;
    }
    const order: Order = {
      starts_at,
      id: newId(),
      state: "HELD",
      expires_at: new Date(
        Math.min(Date.parse(starts_at), now() + ttl * 1000),
      ).toISOString(),
      total_cents: total,
      currency: "MAD",
    };
    await tx.save(key, request, order);
    return order;
  });
}
