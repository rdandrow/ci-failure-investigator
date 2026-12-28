import { api } from "./api.js";

const form = document.querySelector("#checkout");
const services = document.querySelector("#services");
const message = document.querySelector("#message");

function option(rate, first) {
  const input = document.createElement("input");
  Object.assign(input, { type: "radio", name: "service", value: rate.service, checked: first });
  const label = document.createElement("label");
  label.append(input, ` ${rate.service}, ${rate.price}`);
  return label;
}

let latest = 0;

document.querySelector("#find-delivery").addEventListener("click", async () => {
  // Answers can arrive out of order: only the one for the newest postcode is shown.
  const request = ++latest;
  message.textContent = "Asking the carrier...";
  try {
    const rates = await api(`/api/delivery?postcode=${encodeURIComponent(form.postcode.value)}`);
    if (request !== latest) return;
    services.replaceChildren(services.querySelector("legend"), ...rates.map((rate, i) => option(rate, i === 0)));
    message.textContent = `${rates.length} delivery options.`;
  } catch (error) {
    if (request === latest) message.textContent = error.message;
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const order = await api("/api/orders", { method: "POST", body: Object.fromEntries(new FormData(form)) });
    location.assign(`/orders/${order.id}`);
  } catch (error) {
    message.textContent = error.message;
  }
});
