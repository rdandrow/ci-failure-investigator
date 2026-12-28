import type { Pool, PoolClient } from "pg";
import type { Product } from "./catalog.ts";
import { pool } from "./db.ts";
import { UserError } from "./errors.ts";
import { priceCart, type Prices } from "./pricing.ts";

export interface CartLine extends Product {
  quantity: number;
}

export interface Cart {
  lines: CartLine[];
  coupon: string | null;
  prices: Prices;
}

export async function getCart(accountId: number, db: Pool | PoolClient = pool): Promise<Cart> {
  const lines = await db.query<CartLine>(
    `SELECT id, name, description, price_cents, grams, quantity
     FROM cart_items JOIN products ON products.id = product_id
     WHERE account_id = $1 ORDER BY id`,
    [accountId],
  );
  const coupon = await db.query<{ code: string; percent: number }>(
    "SELECT code, percent FROM carts JOIN coupons ON code = coupon_code WHERE account_id = $1",
    [accountId],
  );
  return {
    lines: lines.rows,
    coupon: coupon.rows[0]?.code ?? null,
    prices: priceCart(lines.rows, coupon.rows[0]?.percent ?? 0),
  };
}

export async function addToCart(accountId: number, productId: number): Promise<void> {
  await pool.query(
    `INSERT INTO cart_items (account_id, product_id, quantity) VALUES ($1, $2, 1)
     ON CONFLICT (account_id, product_id) DO UPDATE SET quantity = cart_items.quantity + 1`,
    [accountId, productId],
  );
}

export async function setQuantity(accountId: number, productId: number, quantity: number): Promise<void> {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 99) throw new UserError(400, "Choose a quantity from 0 to 99.");
  if (quantity === 0) {
    await pool.query("DELETE FROM cart_items WHERE account_id = $1 AND product_id = $2", [accountId, productId]);
  } else {
    await pool.query("UPDATE cart_items SET quantity = $3 WHERE account_id = $1 AND product_id = $2", [accountId, productId, quantity]);
  }
}

export async function applyCoupon(accountId: number, code: string): Promise<void> {
  const { rowCount } = await pool.query(
    "UPDATE carts SET coupon_code = code FROM coupons WHERE account_id = $1 AND code = $2",
    [accountId, code.trim().toUpperCase()],
  );
  if (rowCount === 0) throw new UserError(404, "We don't know that coupon.");
}
