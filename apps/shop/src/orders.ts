import { getCart } from "./cart.ts";
import { deliveryRates } from "./carrier.ts";
import { pool, transaction } from "./db.ts";
import { UserError } from "./errors.ts";

export interface OrderRequest {
  postcode: string;
  service: string;
  /** YYYY-MM-DD */
  deliveryDate: string;
}

export interface Order {
  id: number;
  service: string;
  delivery_date: string;
  goods_cents: number;
  delivery_cents: number;
}

const today = (): string => new Date().toISOString().slice(0, 10);

export function checkDeliveryDate(date: string): void {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || Number.isNaN(Date.parse(date))) throw new UserError(400, "Choose a delivery date.");
  if (date <= today()) throw new UserError(400, "Choose a delivery date after today.");
}

export async function placeOrder(accountId: number, request: OrderRequest): Promise<number> {
  checkDeliveryDate(request.deliveryDate);
  const grams = (await getCart(accountId)).lines.reduce((sum, line) => sum + line.grams * line.quantity, 0);
  if (grams === 0) throw new UserError(400, "Your cart is empty.");
  const rate = (await deliveryRates(request.postcode, grams)).find((r) => r.service === request.service);
  if (!rate) throw new UserError(400, "Choose a delivery service.");

  return transaction(async (client) => {
    // Locks the cart, so a second request for the same cart waits and then finds it empty.
    await client.query("SELECT 1 FROM carts WHERE account_id = $1 FOR UPDATE", [accountId]);
    const cart = await getCart(accountId, client);
    if (cart.lines.length === 0) throw new UserError(400, "Your cart is empty.");
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO orders (account_id, service, delivery_date, goods_cents, delivery_cents)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [accountId, rate.service, request.deliveryDate, cart.prices.total, rate.cents],
    );
    const id = rows[0]!.id;
    for (const line of cart.lines) {
      await client.query("INSERT INTO order_items (order_id, product_id, quantity, price_cents) VALUES ($1, $2, $3, $4)", [
        id, line.id, line.quantity, line.price_cents,
      ]);
    }
    await client.query("DELETE FROM cart_items WHERE account_id = $1", [accountId]);
    await client.query("UPDATE carts SET coupon_code = NULL WHERE account_id = $1", [accountId]);
    return id;
  });
}

export async function getOrders(accountId: number): Promise<Order[]> {
  const { rows } = await pool.query<Order>(
    `SELECT id, service, to_char(delivery_date, 'YYYY-MM-DD') AS delivery_date, goods_cents, delivery_cents
     FROM orders WHERE account_id = $1 ORDER BY id DESC`,
    [accountId],
  );
  return rows;
}
