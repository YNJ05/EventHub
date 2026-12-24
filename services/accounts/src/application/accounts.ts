import { Identity, Profiles } from "../ports/accounts";
import { active, administrator, Denied, displayName } from "../domain/profile";
export class Accounts {
  constructor(
    private identity: Identity,
    private profiles: Profiles,
  ) {}
  private async session(header: string) {
    const principal = await this.identity.verify(header);
    return {
      user: active(await this.profiles.resolve(principal)),
      issuer: principal.issuer,
    };
  }
  async me(header: string) {
    return (await this.session(header)).user;
  }
  async edit(header: string, body: Record<string, unknown>) {
    const user = await this.me(header);
    if (!body || Object.keys(body).length !== 1)
      throw new Denied(422, "DISPLAY_NAME_ONLY");
    return this.profiles.rename(user.id, displayName(body.display_name));
  }
  async list(header: string) {
    const { user, issuer } = await this.session(header);
    administrator(user);
    return this.profiles.list(issuer);
  }
  async moderate(header: string, id: string, action: string, role?: unknown) {
    const { user, issuer } = await this.session(header);
    administrator(user);
    if (user.id === id) throw new Denied(403, "SELF_MODERATION");
    if (action === "block" || action === "unblock")
      return this.profiles.update(issuer, id, { blocked: action === "block" });
    if (action === "role" && (role === "organizer" || role === "attendee"))
      return this.profiles.update(issuer, id, { role });
    throw new Denied(422, "INVALID_ACTION");
  }
}
