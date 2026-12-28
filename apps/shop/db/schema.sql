DROP TABLE IF EXISTS order_items, orders, cart_items, carts, sessions, accounts, coupons, products;

CREATE TABLE products (
  id serial PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL,
  price_cents integer NOT NULL CHECK (price_cents > 0),
  grams integer NOT NULL CHECK (grams > 0)
);

CREATE TABLE coupons (
  code text PRIMARY KEY,
  percent integer NOT NULL CHECK (percent BETWEEN 1 AND 100)
);

CREATE TABLE accounts (
  id serial PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL
);

CREATE TABLE sessions (
  token text PRIMARY KEY,
  account_id integer NOT NULL REFERENCES accounts
);

CREATE TABLE carts (
  account_id integer PRIMARY KEY REFERENCES accounts,
  coupon_code text REFERENCES coupons
);

CREATE TABLE cart_items (
  account_id integer NOT NULL REFERENCES carts,
  product_id integer NOT NULL REFERENCES products,
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (account_id, product_id)
);

CREATE TABLE orders (
  id serial PRIMARY KEY,
  account_id integer NOT NULL REFERENCES accounts,
  service text NOT NULL,
  delivery_date date NOT NULL,
  goods_cents integer NOT NULL,
  delivery_cents integer NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id integer NOT NULL REFERENCES orders,
  product_id integer NOT NULL REFERENCES products,
  quantity integer NOT NULL,
  price_cents integer NOT NULL,
  PRIMARY KEY (order_id, product_id)
);
