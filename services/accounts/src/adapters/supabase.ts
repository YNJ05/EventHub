import { Denied } from "../domain/profile";
import { Identity } from "../ports/accounts";
const mode = process.env.AUTH_MODE;
const hosted = mode === "hosted";
const origin = process.env.SUPABASE_URL?.replace(/\/$/, "");
const key = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!["local", "hosted"].includes(mode || ""))
  throw Error("AUTH_MODE must be local or hosted");
if (
  hosted &&
  (!origin ||
    !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origin) ||
    !key?.startsWith("sb_publishable_"))
)
  throw Error("Invalid hosted Supabase configuration");
const issuer = hosted ? origin + "/auth/v1" : "http://auth:9999";
async function request(path: string, body?: unknown, authorization?: string) {
  let response: Response;
  try {
    response = await fetch(issuer + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        ...(hosted ? { apikey: key! } : {}),
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    throw new Denied(503, "AUTH_UNAVAILABLE");
  }
  if (!response.ok) {
    if (response.status === 429) throw new Denied(429, "AUTH_RATE_LIMIT");
    if (response.status >= 500) throw new Denied(503, "AUTH_UNAVAILABLE");
    if (path === "/signup") throw new Denied(422, "REGISTRATION_FAILED");
    throw new Denied(401, "UNAUTHORIZED");
  }
  return response.json();
}
export const authReady = () => request("/settings");
export const identity: Identity = {
  async verify(header) {
    if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/i.test(header || ""))
      throw new Denied(401, "UNAUTHORIZED");
    const u = await request("/user", undefined, header);
    if (!u.id || !u.email || !u.email_confirmed_at)
      throw new Denied(401, "UNCONFIRMED");
    return { issuer, subject: u.id, email: u.email };
  },
};
export async function credentials(
  register: boolean,
  body: Record<string, unknown>,
) {
  if (
    !body ||
    Object.keys(body).some((k) => !["email", "password"].includes(k)) ||
    typeof body.email !== "string" ||
    body.email.length > 254 ||
    !/^\S+@\S+\.\S+$/.test(body.email) ||
    typeof body.password !== "string" ||
    body.password.length < (register ? 10 : 1) ||
    Buffer.byteLength(body.password) > 72
  )
    throw new Denied(422, "INVALID_CREDENTIALS");
  const result = await request(
    register ? "/signup" : "/token?grant_type=password",
    { email: body.email.trim(), password: body.password },
  );
  if (!result.access_token) {
    if (register) return { confirmation_required: true };
    throw new Denied(401, "UNAUTHORIZED");
  }
  return {
    access_token: String(result.access_token),
    expires_in: Number(result.expires_in),
    token_type: "Bearer",
  };
}
