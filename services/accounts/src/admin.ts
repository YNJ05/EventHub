import { Pool } from "pg";
const { isUuid } = require("@eventhub/contracts");
async function main() {
  const id = process.argv[2];
  if (!isUuid(id)) throw new Error("Expected profile UUID");
  const issuer =
    process.env.AUTH_MODE === "local"
      ? "http://auth:9999"
      : process.env.SUPABASE_URL?.replace(/\/$/, "") + "/auth/v1";
  const db = new Pool();
  try {
    const { rowCount } = await db.query(
      "UPDATE profiles SET role='administrator' WHERE id=$1 AND issuer=$2 AND NOT blocked",
      [id, issuer],
    );
    if (!rowCount) throw Error("Active profile not found for this provider");
    console.log("Administrator enabled for " + id);
  } finally {
    await db.end();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
