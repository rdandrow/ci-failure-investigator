import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { pool, transaction } from "./db.ts";
import { UserError } from "./errors.ts";

const derive = promisify<string, string, number, Buffer>(scrypt);

export interface Account {
  id: number;
  email: string;
}

async function hash(password: string, salt = randomBytes(16).toString("hex")): Promise<string> {
  return `${salt}:${(await derive(password, salt, 32)).toString("hex")}`;
}

export async function createAccount(email: string, password: string): Promise<Account> {
  const passwordHash = await hash(password);
  return transaction(async (client) => {
    const { rows } = await client.query<Account>(
      "INSERT INTO accounts (email, password_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id, email",
      [email, passwordHash],
    );
    const account = rows[0];
    if (!account) throw new UserError(409, "There's already an account with that email.");
    await client.query("INSERT INTO carts (account_id) VALUES ($1)", [account.id]);
    return account;
  });
}

export async function signIn(email: string, password: string): Promise<Account> {
  const { rows } = await pool.query<Account & { password_hash: string }>(
    "SELECT id, email, password_hash FROM accounts WHERE email = $1",
    [email],
  );
  const found = rows[0];
  const salt = found?.password_hash.split(":")[0] ?? "none";
  const given = Buffer.from(await hash(password, salt));
  const stored = Buffer.from(found?.password_hash ?? "");
  if (!found || given.length !== stored.length || !timingSafeEqual(given, stored)) {
    throw new UserError(401, "That email and password don't match.");
  }
  return { id: found.id, email: found.email };
}

export async function startSession(account: Account): Promise<string> {
  const token = randomBytes(24).toString("hex");
  await pool.query("INSERT INTO sessions (token, account_id) VALUES ($1, $2)", [token, account.id]);
  return token;
}

export async function accountFor(token: string | undefined): Promise<Account | undefined> {
  if (!token) return undefined;
  const { rows } = await pool.query<Account>(
    "SELECT accounts.id, email FROM sessions JOIN accounts ON accounts.id = account_id WHERE token = $1",
    [token],
  );
  return rows[0];
}
