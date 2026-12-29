import { pool } from "./db.ts";

export interface Product {
  id: number;
  name: string;
  description: string;
  price_cents: number;
  grams: number;
}

export interface SearchResult {
  total: number;
  products: Product[];
}

const PAGE_SIZE = 24;

/** How well a product matches: a name that starts with the words beats one that holds them. */
function score(product: Product, words: string[]): number {
  const name = product.name.toLowerCase();
  let points = 0;
  for (const word of words) {
    if (name.startsWith(word)) points += 4;
    if (name.split(" ").includes(word)) points += 3;
    if (name.includes(word)) points += 2;
    if (product.description.toLowerCase().includes(word)) points += 1;
  }
  return points;
}

/** Products whose name or description has every word, best match first. */
export async function search(query: string): Promise<SearchResult> {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const patterns = words.map((word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`);
  const { rows } = await pool.query<Product>(
    "SELECT id, name, description, price_cents, grams FROM products WHERE (name || ' ' || description) ILIKE ALL ($1)",
    [patterns],
  );
  const ranked = rows
    .map((product) => ({ product, points: score(product, words) }))
    .sort((a, b) => b.points - a.points || a.product.id - b.product.id);
  return { total: rows.length, products: ranked.slice(0, PAGE_SIZE).map((r) => r.product) };
}

export async function getProduct(id: number): Promise<Product | undefined> {
  const { rows } = await pool.query<Product>("SELECT id, name, description, price_cents, grams FROM products WHERE id = $1", [id]);
  return rows[0];
}
