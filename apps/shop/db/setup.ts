// Creates the tables and fills them with the sample catalog. The catalog is generated, but
// the same every time.
import { readFileSync } from "node:fs";
import { createAccount } from "../src/accounts.ts";
import { pool } from "../src/db.ts";

const MATERIALS = ["Steel", "Oak", "Copper", "Glass", "Stoneware", "Bamboo", "Marble", "Enamel", "Cast Iron", "Walnut"];
const STYLES = ["Classic", "Modern", "Rustic", "Compact", "Family", "Everyday", "Studio", "Heritage"];
const ITEMS: [name: string, use: string, cents: number, grams: number][] = [
  ["Mug", "Holds a generous coffee and keeps it warm.", 1200, 350],
  ["Mixing Bowl", "Deep enough to whisk in without a mess.", 2400, 900],
  ["Measuring Jug", "Marked in millilitres and cups.", 1600, 400],
  ["Serving Platter", "Room for a roast and everything around it.", 3600, 1400],
  ["Salad Bowl", "Wide and shallow, made for tossing.", 2800, 1100],
  ["Rolling Pin", "Balanced, with a smooth finish.", 1800, 700],
  ["Chopping Board", "Kind to knives and simple to clean.", 3200, 1500],
  ["Milk Pan", "Pours cleanly from either side.", 2600, 800],
  ["Muffin Tin", "Makes twelve, and releases them.", 1900, 600],
  ["Pepper Mill", "Grinds from fine to coarse.", 2200, 300],
];
const SIZES = ["Small", "Medium", "Large"];

/** Products the shop features by name. The tests rely on these. */
const FEATURED: [name: string, description: string, cents: number, grams: number][] = [
  ["Chef's Knife", "A 20 cm blade that stays sharp.", 6400, 250],
  ["Harbour Teapot", "Pours without a drip. Serves four.", 3450, 800],
  ["Linen Tea Towel", "Dries glasses without leaving lint.", 900, 120],
  ["Espresso Cup", "Thick walls, small handle.", 750, 180],
];

const client = await pool.connect();
await client.query(readFileSync(new URL("schema.sql", import.meta.url), "utf8"));

const rows = [...FEATURED];
for (let range = 1; range <= 6; range++) {
  for (const material of MATERIALS) {
    for (const style of STYLES) {
      for (const [item, use, cents, grams] of ITEMS) {
        const size = SIZES[(range + rows.length) % SIZES.length];
        rows.push([`${style} ${material} ${item} No. ${range}`, `${size}. ${use}`, cents + range * 50, grams]);
      }
    }
  }
}
await client.query(
  "INSERT INTO products (name, description, price_cents, grams) SELECT * FROM unnest($1::text[], $2::text[], $3::int[], $4::int[])",
  [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2]), rows.map((r) => r[3])],
);
await client.query("INSERT INTO coupons (code, percent) VALUES ('WELCOME10', 10), ('KITCHEN25', 25)");
client.release();

await createAccount("demo@shop.example", "demo-password");
await pool.end();
console.log(`${rows.length} products, 2 coupons, 1 account`);
