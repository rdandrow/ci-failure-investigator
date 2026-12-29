import type { Locator, Page } from "@playwright/test";

export class SearchPage {
  readonly input: Locator;
  readonly count: Locator;
  readonly products: Locator;
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
    this.input = page.getByRole("searchbox", { name: "Search" });
    this.count = page.getByRole("status");
    this.products = page.getByRole("list", { name: "Products" }).getByRole("link");
  }

  async open(): Promise<void> {
    await this.page.goto("/");
  }

  /** Types the way a person does, one key after another. */
  async type(text: string): Promise<void> {
    await this.input.pressSequentially(text, { delay: 40 });
  }
}
