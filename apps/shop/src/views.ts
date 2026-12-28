import type { Account } from "./accounts.ts";
import type { Cart } from "./cart.ts";
import type { Product, SearchResult } from "./catalog.ts";
import type { Order } from "./orders.ts";
import { formatMoney } from "./pricing.ts";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

function page(title: string, account: Account | undefined, body: string, script?: string): string {
  const nav = account
    ? `<a href="/cart">Cart</a> <a href="/orders">Orders</a> <form method="post" action="/logout"><button>Sign out</button></form>`
    : `<a href="/login">Sign in</a>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} - Shop</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/public/style.css">
</head>
<body>
<header><a href="/">Shop</a> <nav aria-label="Main">${nav}</nav></header>
<main>
<h1>${escape(title)}</h1>
${body}
</main>
${script ? `<script type="module" src="/public/${script}"></script>` : ""}
</body>
</html>`;
}

export const productCount = (n: number): string => (n === 1 ? "1 product" : `${n} products`);

export function catalogPage(account: Account | undefined, { total, products }: SearchResult): string {
  const items = products.map((p) => `<li><a href="/products/${p.id}">${escape(p.name)}</a> <span>${formatMoney(p.price_cents)}</span></li>`);
  return page("Kitchenware", account, `
<label>Search <input type="search" id="search" autocomplete="off"></label>
<p role="status" id="count">${productCount(total)}</p>
<ul id="results" aria-label="Products">${items.join("")}</ul>`, "search.js");
}

export function productPage(account: Account | undefined, product: Product): string {
  return page(product.name, account, `
<p>${escape(product.description)}</p>
<p>${formatMoney(product.price_cents)}</p>
<form method="post" action="/cart/items">
<input type="hidden" name="product" value="${product.id}">
<button>Add to cart</button>
</form>`);
}

export function loginPage(message?: string): string {
  return page("Sign in", undefined, `
${message ? `<p role="alert">${escape(message)}</p>` : ""}
<form method="post" action="/login">
<label>Email <input type="email" name="email" required></label>
<label>Password <input type="password" name="password" required></label>
<button>Sign in</button>
</form>`);
}

export function cartPage(account: Account, cart: Cart): string {
  if (cart.lines.length === 0) return page("Your cart", account, "<p>Your cart is empty.</p>");
  const rows = cart.lines.map((line) => `<tr>
<th scope="row">${escape(line.name)}</th>
<td>${formatMoney(line.price_cents)}</td>
<td><input type="number" min="0" max="99" value="${line.quantity}" data-product="${line.id}" aria-label="Quantity of ${escape(line.name)}"></td>
</tr>`);
  return page("Your cart", account, `
<table>
<thead><tr><th scope="col">Product</th><th scope="col">Price</th><th scope="col">Quantity</th></tr></thead>
<tbody>${rows.join("\n")}</tbody>
</table>
<form id="coupon">
<label>Coupon <input name="code" value="${escape(cart.coupon ?? "")}" autocomplete="off"></label>
<button>Apply</button>
</form>
<p role="status" id="message"></p>
<dl>
<div><dt>Subtotal</dt><dd id="subtotal">${formatMoney(cart.prices.subtotal)}</dd></div>
<div><dt>Discount</dt><dd id="discount">${formatMoney(cart.prices.discount)}</dd></div>
<div><dt>Total</dt><dd id="total">${formatMoney(cart.prices.total)}</dd></div>
</dl>
<p><a href="/checkout">Check out</a></p>`, "cart.js");
}

export function checkoutPage(account: Account, cart: Cart): string {
  return page("Checkout", account, `
<p>Goods: <strong>${formatMoney(cart.prices.total)}</strong></p>
<form id="checkout">
<label>Postcode <input name="postcode" autocomplete="off" required></label>
<button type="button" id="find-delivery">Find delivery options</button>
<fieldset id="services"><legend>Delivery</legend></fieldset>
<label>Delivery date <input type="date" name="deliveryDate" required></label>
<button>Place order</button>
</form>
<p role="status" id="message"></p>`, "checkout.js");
}

export function orderPage(account: Account, order: Order): string {
  return page("Thank you", account, `
<p>Order ${order.id} arrives on ${order.delivery_date} by ${escape(order.service)}.</p>
<dl>
<div><dt>Goods</dt><dd>${formatMoney(order.goods_cents)}</dd></div>
<div><dt>Delivery</dt><dd>${formatMoney(order.delivery_cents)}</dd></div>
<div><dt>Total</dt><dd>${formatMoney(order.goods_cents + order.delivery_cents)}</dd></div>
</dl>`);
}

export function ordersPage(account: Account, orders: Order[]): string {
  if (orders.length === 0) return page("Your orders", account, "<p>No orders yet.</p>");
  const items = orders.map((o) => `<li><a href="/orders/${o.id}">Order ${o.id}</a>, ${formatMoney(o.goods_cents + o.delivery_cents)}</li>`);
  return page("Your orders", account, `<ul aria-label="Orders">${items.join("")}</ul>`);
}

export function errorPage(title: string, message: string): string {
  return page(title, undefined, `<p role="alert">${escape(message)}</p>`);
}
