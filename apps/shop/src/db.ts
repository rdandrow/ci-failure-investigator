import pg from "pg";

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://shop@127.0.0.1:5432/shop",
  max: 10,
});

// An idle connection that drops is replaced on the next query, so it's only worth a line.
pool.on("error", (error) => console.error(`database connection lost: ${error.message}`));

/** Runs `work` in a transaction. */
export async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Whether an error means Postgres can't be reached, as opposed to a query that failed. */
export function isConnectionError(error: unknown): error is Error {
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  return ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "57P01", "57P03"].includes(code);
}
