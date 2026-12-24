import type { Listing } from "../domain/event";
export type Filters = {
  q?: string;
  category?: string;
  city?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: string;
  status?: string;
};
export interface Events {
  insert(e: Listing): Promise<Listing>;
  change(id: string, fn: (old: Listing) => Listing): Promise<Listing>;
  get(id: string): Promise<Listing>;
  search(
    filters: Filters,
    scope: "public" | "mine" | "admin",
    owner?: string,
  ): Promise<{ items: Listing[]; next_cursor: string | null }>;
}
