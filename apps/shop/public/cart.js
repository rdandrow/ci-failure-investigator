import { api } from "./api.js";

const message = document.querySelector("#message");

function show(prices) {
  for (const name of ["subtotal", "discount", "total"]) document.querySelector(`#${name}`).textContent = prices[name];
}

for (const input of document.querySelectorAll("input[data-product]")) {
  input.addEventListener("change", async () => {
    try {
      show(await api(`/api/cart/items/${input.dataset.product}`, { method: "PUT", body: { quantity: input.value } }));
      message.textContent = "Cart updated.";
    } catch (error) {
      message.textContent = error.message;
    }
  });
}

document.querySelector("#coupon").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    show(await api("/api/cart/coupon", { method: "PUT", body: { code: event.target.code.value } }));
    message.textContent = "Coupon applied.";
  } catch (error) {
    message.textContent = error.message;
  }
});
