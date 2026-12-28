import { expect, test } from "./fixtures.ts";

test("adding a product shows it in the cart", async ({ cartPage }) => {
  await cartPage.add("Harbour Teapot");
  await expect(cartPage.quantity("Harbour Teapot")).toHaveValue("1");
  await expect(cartPage.total).toHaveText("$34.50");
});

test("changing the quantity changes the total", async ({ cartPage }) => {
  await cartPage.add("Linen Tea Towel");
  await cartPage.setQuantity("Linen Tea Towel", 3);
  await expect(cartPage.message).toHaveText("Cart updated.");
  await expect(cartPage.total).toHaveText("$27.00");
});

test("a coupon takes its share off the whole cart", async ({ cartPage }) => {
  await cartPage.add("Harbour Teapot");
  await cartPage.add("Linen Tea Towel");
  await cartPage.setQuantity("Linen Tea Towel", 2);
  await expect(cartPage.subtotal).toHaveText("$52.50");
  await cartPage.applyCoupon("welcome10");
  await expect(cartPage.message).toHaveText("Coupon applied.");
  await expect(cartPage.discount).toHaveText("$5.25");
  await expect(cartPage.total).toHaveText("$47.25");
});

test("says so when a coupon doesn't exist", async ({ cartPage }) => {
  await cartPage.add("Espresso Cup");
  await cartPage.applyCoupon("nope");
  await expect(cartPage.message).toHaveText("We don't know that coupon.");
});
