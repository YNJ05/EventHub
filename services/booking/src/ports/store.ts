import type { Hold, Line, Order } from "../domain/hold";
export interface Transaction {
  prior(key: string, request: Hold): Promise<Order | undefined>;
  take(
    event: string,
    line: Line,
  ): Promise<{ price: number; starts_at: string }>;
  save(key: string, request: Hold, order: Order): Promise<void>;
}
export interface Store {
  transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T>;
}
