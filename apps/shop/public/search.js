import { api } from "./api.js";

const input = document.querySelector("#search");
const count = document.querySelector("#count");
const results = document.querySelector("#results");

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

function show({ total, products }) {
  count.textContent = total === 1 ? "1 product" : `${total} products`;
  results.replaceChildren(
    ...products.map((product) => {
      const link = document.createElement("a");
      link.href = `/products/${product.id}`;
      link.textContent = product.name;
      const price = document.createElement("span");
      price.textContent = money(product.price_cents);
      const item = document.createElement("li");
      item.append(link, " ", price);
      return item;
    }),
  );
}

let latest = 0;

input.addEventListener("input", async () => {
  // Answers can arrive out of order: only the one for the newest text is shown.
  const request = ++latest;
  try {
    const found = await api(`/api/products?q=${encodeURIComponent(input.value)}`);
    if (request === latest) show(found);
  } catch (error) {
    if (request === latest) count.textContent = `Search isn't working: ${error.message}`;
  }
});
