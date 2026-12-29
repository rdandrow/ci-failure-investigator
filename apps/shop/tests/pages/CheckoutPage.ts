import type { Locator, Page, Response } from "@playwright/test";

export class CheckoutPage {
  readonly services: Locator;
  readonly message: Locator;
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.services = page.getByRole("group", { name: "Delivery" }).getByRole("radio");
    this.message = page.getByRole("status");
  }

  async open(): Promise<void> {
    await this.page.goto("/checkout");
  }

  async findDelivery(postcode: string): Promise<void> {
    await this.page.getByRole("textbox", { name: "Postcode" }).fill(postcode);
    await this.page.getByRole("button", { name: "Find delivery options" }).click();
  }

  /** The shop's answer to a question about one postcode, whenever it comes. */
  answerFor(postcode: string): Promise<Response> {
    return this.page.waitForResponse((response) => response.url().endsWith(`postcode=${encodeURIComponent(postcode)}`));
  }

  async chooseService(name: string): Promise<void> {
    await this.page.getByRole("radio", { name }).check();
  }

  async chooseDate(date: string): Promise<void> {
    await this.page.getByLabel("Delivery date").fill(date);
  }

  async placeOrder(): Promise<void> {
    await this.page.getByRole("button", { name: "Place order" }).click();
  }
}
