import { pool, replayAll } from "./adapters/postgres";
replayAll()
  .then((counts) => console.log(JSON.stringify(counts)))
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
