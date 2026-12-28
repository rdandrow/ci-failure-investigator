# Shop

A small kitchenware shop: sign in, search, fill a cart, check out.

Server-rendered pages on Node's own HTTP server, a little browser JavaScript in
`public/`, and Postgres. Delivery prices come from a carrier's rates service.

## Running it

| Variable | What it is | Default |
|---|---|---|
| `DATABASE_URL` | Postgres | `postgres://shop@127.0.0.1:5432/shop` |
| `CARRIER_URL` | The carrier's rates service | `http://127.0.0.1:4100` |
| `PORT` | Where the shop listens | `3000` |

```sh
npm ci
npm run db:setup    # creates the tables and the sample catalog
npm start
npm run e2e         # Playwright, against its own copy of the server
```

## Layout

- `src/server.ts`: routes. `src/views.ts`: the pages.
- `src/pricing.ts`: what a cart costs. All money is in cents.
- `src/catalog.ts`, `src/cart.ts`, `src/orders.ts`, `src/accounts.ts`: one per table group.
- `src/carrier.ts`: delivery prices.
- `tests/`: end-to-end tests. Each test signs up its own shopper unless it says otherwise.
