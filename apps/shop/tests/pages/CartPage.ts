import type { Locator, Page } from "@playwright/test";

export class CartPage {
  readonly subtotal: Locator;
  readonly discount: Locator;
  readonly total: Locator;
  readonly message: Locator;
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.subtotal = page.locator("#subtotal");
    this.discount = page.locator("#discount");
    this.total = page.locator("#total");
    this.message = page.getByRole("status");
  }

  async open(): Promise<void> {
    await this.page.goto("/cart");
  }

  /** Finds a product by its name and adds one to the cart. */
  async add(name: string): Promise<void> {
    await this.page.goto("/");
    await this.page.getByRole("searchbox", { name: "Search" }).fill(name);
    await this.page.getByRole("link", { name, exact: true }).click();
    await this.page.getByRole("button", { name: "Add to cart" }).click();
    await this.page.waitForURL("/cart");
  }

  quantity(name: string): Locator {
    return this.page.getByRole("spinbutton", { name: `Quantity of ${name}` });
  }

  async setQuantity(name: string, quantity: number): Promise<void> {
    await this.quantity(name).fill(String(quantity));
    await this.quantity(name).press("Tab");
  }

  async applyCoupon(code: string): Promise<void> {
    await this.page.getByRole("textbox", { name: "Coupon" }).fill(code);
    await this.page.getByRole("button", { name: "Apply" }).click();
  }
}
