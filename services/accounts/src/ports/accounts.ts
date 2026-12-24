import type { Profile } from "../domain/profile";
export type Principal = { issuer: string; subject: string; email: string };
export interface Identity {
  verify(header: string): Promise<Principal>;
}
export interface Profiles {
  resolve(user: Principal): Promise<Profile>;
  rename(id: string, name: string): Promise<Profile>;
  list(issuer: string): Promise<Profile[]>;
  update(
    issuer: string,
    id: string,
    change: { role?: "organizer" | "attendee"; blocked?: boolean },
  ): Promise<Profile>;
}
