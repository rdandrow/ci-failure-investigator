export interface PricedLine {
  price_cents: number;
  quantity: number;
}

export interface Prices {
  subtotal: number;
  discount: number;
  total: number;
}

/** What a cart costs, before delivery. The discount is rounded once, on the whole cart. */
export function priceCart(lines: readonly PricedLine[], percentOff: number): Prices {
  const subtotal = lines.reduce((sum, line) => sum + line.price_cents * line.quantity, 0);
  const discount = Math.round((subtotal * percentOff) / 100);
  return { subtotal, discount, total: subtotal - discount };
}

export function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
