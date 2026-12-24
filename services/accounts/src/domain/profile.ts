export type Role = "attendee" | "organizer" | "administrator";
export type Profile = {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  blocked: boolean;
};
export class Denied extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
export function active(p: Profile) {
  if (p.blocked) throw new Denied(403, "BLOCKED");
  return p;
}
export function administrator(p: Profile) {
  if (active(p).role !== "administrator") throw new Denied(403, "ADMIN_ONLY");
}
export function displayName(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > 80 ||
    /[\x00-\x1f]/.test(value)
  )
    throw new Denied(422, "INVALID_NAME");
  return value.trim();
}
