import { randomUUID } from "node:crypto";
import { test as base, type Page } from "@playwright/test";
import { CartPage } from "./pages/CartPage.ts";
import { CheckoutPage } from "./pages/CheckoutPage.ts";
import { SearchPage } from "./pages/SearchPage.ts";

interface Fixtures {
  /** A page signed in as a shopper of its own, with an empty cart. */
  shopper: Page;
  searchPage: SearchPage;
  cartPage: CartPage;
  checkoutPage: CheckoutPage;
}

export const test = base.extend<Fixtures>({
  shopper: async ({ page }, use) => {
    const response = await page.request.post("/api/accounts", {
      data: { email: `${randomUUID()}@shop.example`, password: "a-long-password" },
    });
    if (!response.ok()) throw new Error(`Couldn't sign up a shopper: ${response.status()} ${await response.text()}`);
    await use(page);
  },
  searchPage: async ({ page }, use) => use(new SearchPage(page)),
  cartPage: async ({ shopper }, use) => use(new CartPage(shopper)),
  checkoutPage: async ({ shopper }, use) => use(new CheckoutPage(shopper)),
});

export { expect } from "@playwright/test";

/** A date some days from now, as a date field takes it. */
export function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
