import { expect, test } from "./fixtures.ts";

test("narrows the list as you type", async ({ searchPage }) => {
  await searchPage.open();
  await searchPage.type("teapot");
  await expect(searchPage.count).toHaveText("1 product");
  await expect(searchPage.products).toHaveText(["Harbour Teapot"]);
});

test("finds a product with an apostrophe in its name", async ({ searchPage }) => {
  await searchPage.open();
  await searchPage.input.fill("chef's");
  await expect(searchPage.products).toHaveText(["Chef's Knife"]);
});

test("puts names that start with the words first", async ({ searchPage }) => {
  await searchPage.open();
  await searchPage.input.fill("espresso cup");
  await expect(searchPage.products.first()).toHaveText("Espresso Cup");
});

test("says when nothing matches", async ({ searchPage }) => {
  await searchPage.open();
  await searchPage.input.fill("bicycle");
  await expect(searchPage.count).toHaveText("0 products");
});
