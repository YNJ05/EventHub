export const categories = ["concert", "conference", "sports", "workshop"];
type Status =
  | "DRAFT"
  | "PENDING_REVIEW"
  | "PUBLISHED"
  | "SUSPENDED"
  | "CANCELLED"
  | "REMOVED";
export type Actor = { id: string; role: string };
export type Tariff = {
  ticket_type_id: string;
  name: string;
  capacity: number;
  price_cents: number;
};
export type Details = {
  title: string;
  description: string;
  venue: string;
  city: string;
  category: string;
  starts_at: string;
  tariffs: Tariff[];
};
export type Listing = Details & {
  id: string;
  organizer_id: string;
  status: Status;
  revision: number;
};
export class Failure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
export function check(
  ok: unknown,
  code = "INVALID_EVENT",
  status = 422,
): asserts ok {
  if (!ok) throw new Failure(status, code);
}
export function authorize(actor: Actor, role: string) {
  check(actor.role === role, "FORBIDDEN", 403);
}
function text(v: unknown, length = 160) {
  check(typeof v === "string" && v.trim() && v.trim().length <= length);
  return v.trim();
}
export function details(
  input: Record<string, unknown>,
  uid: () => string,
  now: number,
  previous?: Listing,
): Details {
  check(
    input &&
      typeof input === "object" &&
      Object.keys(input).length &&
      Object.keys(input).every((k) =>
        [
          "title",
          "description",
          "venue",
          "city",
          "category",
          "starts_at",
          "tariffs",
        ].includes(k),
      ),
  );
  const b = { ...previous, ...input };
  const category = text(b.category);
  check(categories.includes(category), "INVALID_CATEGORY");
  const date = text(b.starts_at);
  check(
    /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(
      date,
    ) &&
      Date.parse(date) > now &&
      new Date(date.slice(0, 10) + "T00:00:00Z").toISOString().slice(0, 10) ===
        date.slice(0, 10),
    "INVALID_DATE",
  );
  const names = new Set<string>();
  const tariffs =
    previous && !Object.hasOwn(input, "tariffs")
      ? previous.tariffs
      : (() => {
          check(
            Array.isArray(input.tariffs) &&
              input.tariffs.length &&
              input.tariffs.length <= 25,
            "INVALID_TARIFFS",
          );
          return input.tariffs.map((t) => {
            check(
              t &&
                Object.keys(t).every((k) =>
                  ["name", "capacity", "price_cents"].includes(k),
                ) &&
                Number.isInteger(t.capacity) &&
                t.capacity > 0 &&
                t.capacity <= 1000000 &&
                Number.isInteger(t.price_cents) &&
                t.price_cents >= 0 &&
                t.price_cents <= 100000000,
              "INVALID_TARIFF",
            );
            const name = text(t.name, 80);
            check(!names.has(name.toLowerCase()), "DUPLICATE_TARIFF");
            names.add(name.toLowerCase());
            return {
              ticket_type_id: uid(),
              name,
              capacity: t.capacity,
              price_cents: t.price_cents,
            };
          });
        })();
  check(
    b.description === undefined ||
      (typeof b.description === "string" && b.description.length <= 5000),
  );
  return {
    title: text(b.title),
    venue: text(b.venue),
    city: text(b.city),
    description: b.description?.trim() || "",
    category,
    starts_at: new Date(date).toISOString(),
    tariffs,
  };
}
export function transition(
  e: Listing,
  action: string,
  actor: Actor,
  now: number,
): Status {
  const admin = ["approve", "suspend", "remove"].includes(action);
  authorize(actor, admin ? "administrator" : "organizer");
  if (!admin) check(e.organizer_id === actor.id, "NOT_OWNER", 403);
  const active = !["CANCELLED", "REMOVED"].includes(e.status);
  if (active && action === "cancel") return "CANCELLED";
  if (active && action === "remove") return "REMOVED";
  if (action === "suspend" && e.status === "PUBLISHED") return "SUSPENDED";
  if (action === "edit" && ["DRAFT", "PENDING_REVIEW"].includes(e.status))
    return "DRAFT";
  check(Date.parse(e.starts_at) > now, "EVENT_STARTED", 409);
  if (action === "publish" && e.status === "DRAFT") return "PENDING_REVIEW";
  if (
    action === "approve" &&
    ["PENDING_REVIEW", "SUSPENDED"].includes(e.status)
  )
    return "PUBLISHED";
  throw new Failure(409, "INVALID_TRANSITION");
}
