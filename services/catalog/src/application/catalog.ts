import { Actor, authorize, details, transition } from "../domain/event";
import { Events, Filters } from "../ports/events";
export class Catalog {
  constructor(
    private events: Events,
    private uid: () => string,
    private now: () => number,
  ) {}
  create(actor: Actor, b: Record<string, unknown>) {
    authorize(actor, "organizer");
    return this.events.insert({
      ...details(b, this.uid, this.now()),
      id: this.uid(),
      organizer_id: actor.id,
      status: "DRAFT",
      revision: 1,
    });
  }
  change(
    actor: Actor,
    id: string,
    action: string,
    b: Record<string, unknown> = {},
  ) {
    return this.events.change(id, (e) => {
      const now = this.now();
      const status = transition(e, action, actor, now);
      return {
        ...e,
        ...(action === "edit" ? details(b, this.uid, now, e) : {}),
        status,
        revision: e.revision + 1,
      };
    });
  }
  list(actor: Actor, scope: "mine" | "admin", filters: Filters) {
    authorize(actor, scope === "mine" ? "organizer" : "administrator");
    return this.events.search(filters, scope, actor.id);
  }
}
