import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { accountFor, createAccount, signIn, startSession, type Account } from "./accounts.ts";
import { addToCart, applyCoupon, getCart, setQuantity } from "./cart.ts";
import { deliveryRates } from "./carrier.ts";
import { getProduct, search } from "./catalog.ts";
import { isConnectionError } from "./db.ts";
import { UserError } from "./errors.ts";
import { getOrders, placeOrder } from "./orders.ts";
import { formatMoney } from "./pricing.ts";
import * as views from "./views.ts";

interface Context {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  account: Account | undefined;
}
type Handler = (context: Context, id: number) => Promise<void>;

const MAX_BODY = 64 * 1024;

async function body(request: IncomingMessage): Promise<Record<string, string>> {
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
    if (text.length > MAX_BODY) throw new UserError(413, "That's too much to send at once.");
  }
  if (request.headers["content-type"]?.startsWith("application/json")) {
    try {
      const parsed: unknown = JSON.parse(text);
      return Object.fromEntries(Object.entries(parsed ?? {}).map(([key, value]) => [key, String(value)]));
    } catch {
      throw new UserError(400, "That request isn't valid JSON.");
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

function html(response: ServerResponse, text: string, status = 200): void {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(text);
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
}

function redirect(response: ServerResponse, to: string): void {
  response.writeHead(303, { location: to }).end();
}

function signedIn(context: Context): Account {
  if (!context.account) throw new UserError(401, "Sign in first.");
  return context.account;
}

async function setSession(response: ServerResponse, account: Account): Promise<void> {
  response.setHeader("set-cookie", `session=${await startSession(account)}; Path=/; HttpOnly; SameSite=Lax`);
}

async function cartSummary(account: Account) {
  const { prices } = await getCart(account.id);
  return {
    subtotal: formatMoney(prices.subtotal),
    discount: formatMoney(prices.discount),
    total: formatMoney(prices.total),
  };
}

const ROUTES: Record<string, Handler> = {
  "GET /health": async ({ response }) => json(response, { ok: true }),

  "GET /": async ({ response, account }) => html(response, views.catalogPage(account, await search(""))),
  "GET /api/products": async ({ response, url }) => json(response, await search(url.searchParams.get("q") ?? "")),
  "GET /products/:id": async ({ response, account }, id) => {
    const product = await getProduct(id);
    if (!product) throw new UserError(404, "We don't sell that.");
    html(response, views.productPage(account, product));
  },

  "GET /login": async ({ response }) => html(response, views.loginPage()),
  "POST /login": async ({ request, response }) => {
    const { email = "", password = "" } = await body(request);
    try {
      await setSession(response, await signIn(email, password));
    } catch (error) {
      if (error instanceof UserError) return html(response, views.loginPage(error.message), error.status);
      throw error;
    }
    redirect(response, "/");
  },
  "POST /logout": async ({ response }) => {
    response.setHeader("set-cookie", "session=; Path=/; Max-Age=0");
    redirect(response, "/");
  },
  "POST /api/accounts": async ({ request, response }) => {
    const { email = "", password = "" } = await body(request);
    if (!email.includes("@") || password.length < 8) throw new UserError(400, "Give an email and a password of 8 characters or more.");
    const account = await createAccount(email, password);
    await setSession(response, account);
    json(response, account, 201);
  },

  "GET /cart": async (context) => {
    const account = signedIn(context);
    html(context.response, views.cartPage(account, await getCart(account.id)));
  },
  "POST /cart/items": async (context) => {
    const account = signedIn(context);
    const { product = "" } = await body(context.request);
    if (!(await getProduct(Number(product) || 0))) throw new UserError(404, "We don't sell that.");
    await addToCart(account.id, Number(product));
    redirect(context.response, "/cart");
  },
  "PUT /api/cart/items/:id": async (context, id) => {
    const account = signedIn(context);
    const { quantity = "" } = await body(context.request);
    await setQuantity(account.id, id, Number(quantity));
    json(context.response, await cartSummary(account));
  },
  "PUT /api/cart/coupon": async (context) => {
    const account = signedIn(context);
    await applyCoupon(account.id, (await body(context.request)).code ?? "");
    json(context.response, await cartSummary(account));
  },

  "GET /checkout": async (context) => {
    const account = signedIn(context);
    const cart = await getCart(account.id);
    if (cart.lines.length === 0) return redirect(context.response, "/cart");
    html(context.response, views.checkoutPage(account, cart));
  },
  "GET /api/delivery": async (context) => {
    const cart = await getCart(signedIn(context).id);
    const grams = cart.lines.reduce((sum, line) => sum + line.grams * line.quantity, 0);
    const rates = await deliveryRates(context.url.searchParams.get("postcode") ?? "", grams);
    json(context.response, rates.map((rate) => ({ ...rate, price: formatMoney(rate.cents) })));
  },
  "POST /api/orders": async (context) => {
    const account = signedIn(context);
    const { postcode = "", service = "", deliveryDate = "" } = await body(context.request);
    json(context.response, { id: await placeOrder(account.id, { postcode, service, deliveryDate }) }, 201);
  },
  "GET /orders": async (context) => {
    const account = signedIn(context);
    html(context.response, views.ordersPage(account, await getOrders(account.id)));
  },
  "GET /orders/:id": async (context, id) => {
    const account = signedIn(context);
    const order = (await getOrders(account.id)).find((o) => o.id === id);
    if (!order) throw new UserError(404, "We can't find that order.");
    html(context.response, views.orderPage(account, order));
  },
};

const PUBLIC: Record<string, string> = {
  "/public/style.css": "text/css",
  "/public/search.js": "text/javascript",
  "/public/cart.js": "text/javascript",
  "/public/checkout.js": "text/javascript",
  "/public/api.js": "text/javascript",
};

function sessionToken(request: IncomingMessage): string | undefined {
  return /(?:^|; )session=([0-9a-f]+)/.exec(request.headers.cookie ?? "")?.[1];
}

function fail(request: IncomingMessage, response: ServerResponse, path: string, error: unknown): void {
  let status = 500;
  let title = "Something went wrong";
  let message = "Something went wrong on our side.";
  if (error instanceof UserError) {
    ({ status, message } = error);
    title = status === 404 ? "Not found" : "That didn't work";
  } else {
    console.error(`${request.method} ${path}:`, error);
    if (isConnectionError(error)) {
      status = 503;
      title = "The shop is closed for a moment";
      message = `The shop can't reach its database (${(error as Error & { code: string }).code}).`;
    }
  }
  if (path.startsWith("/api/")) json(response, { error: message }, status);
  else html(response, views.errorPage(title, message), status);
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://shop");
  const path = url.pathname;
  try {
    const type = PUBLIC[path];
    if (request.method === "GET" && type) {
      response.writeHead(200, { "content-type": type }).end(await readFile(new URL(`..${path}`, import.meta.url)));
      return;
    }
    const id = /\/(\d{1,9})$/.exec(path)?.[1];
    const handler = ROUTES[`${request.method} ${id ? path.replace(/\d+$/, ":id") : path}`];
    if (!handler) throw new UserError(404, "There's no page here.");
    const account = path === "/health" ? undefined : await accountFor(sessionToken(request));
    await handler({ request, response, url, account }, Number(id ?? 0));
  } catch (error) {
    fail(request, response, path, error);
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, "127.0.0.1", () => console.log(`The shop is open at http://127.0.0.1:${port}`));
