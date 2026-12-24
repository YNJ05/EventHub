import { Pool } from "pg";
import { Profiles } from "../ports/accounts";
import { Denied, Profile } from "../domain/profile";
const db = new Pool({ connectionTimeoutMillis: 4000 });
const fields = "id,email,display_name,role,blocked";
export async function init() {
  await db.query(`CREATE TABLE IF NOT EXISTS profiles(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),issuer text NOT NULL,subject uuid NOT NULL,
 email text NOT NULL,display_name text NOT NULL,
 role text NOT NULL DEFAULT 'attendee' CHECK(role IN ('attendee','organizer','administrator')),
 blocked boolean NOT NULL DEFAULT false,UNIQUE(issuer,subject))`);
}
export const ready = () => db.query("SELECT 1");
async function one(sql: string, params: unknown[]) {
  const { rows } = await db.query<Profile>(sql, params);
  if (!rows[0]) throw new Denied(404, "PROFILE_NOT_FOUND");
  return rows[0];
}
export const profiles: Profiles = {
  async resolve({ issuer, subject, email }) {
    const params = [issuer, subject, email];
    const { rows } = await db.query<Profile>(
      "SELECT " +
        fields +
        " FROM profiles WHERE issuer=$1 AND subject=$2 AND email=$3",
      params,
    );
    if (rows[0]) return rows[0];
    return one(
      `INSERT INTO profiles(issuer,subject,email,display_name) VALUES($1,$2,$3,'Participant')
 ON CONFLICT(issuer,subject) DO UPDATE SET email=excluded.email RETURNING ${fields}`,
      params,
    );
  },
  rename: (id, name) =>
    one(
      `UPDATE profiles SET display_name=$2 WHERE id=$1 AND NOT blocked RETURNING ${fields}`,
      [id, name],
    ),
  async list(issuer) {
    return (
      await db.query<Profile>(
        "SELECT " + fields + " FROM profiles WHERE issuer=$1 ORDER BY email",
        [issuer],
      )
    ).rows;
  },
  update: (issuer, id, change) =>
    one(
      `UPDATE profiles SET role=coalesce($3,role),blocked=coalesce($4,blocked)
 WHERE issuer=$1 AND id=$2 AND role<>'administrator' RETURNING ${fields}`,
      [issuer, id, change.role, change.blocked],
    ),
};
