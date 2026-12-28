import { daysFromNow, expect, test } from "./fixtures.ts";

test.beforeEach(async ({ cartPage, checkoutPage }) => {
  await cartPage.add("Harbour Teapot");
  await checkoutPage.open();
});

test("places an order and empties the cart", async ({ cartPage, checkoutPage, shopper }) => {
  await checkoutPage.findDelivery("AB1 2CD");
  await checkoutPage.chooseService("Express");
  await checkoutPage.chooseDate(daysFromNow(7));
  await checkoutPage.placeOrder();
  await expect(shopper.getByRole("heading", { level: 1 })).toHaveText("Thank you");
  await expect(shopper.getByText("$44.40")).toBeVisible();
  await cartPage.open();
  await expect(shopper.getByText("Your cart is empty.")).toBeVisible();
});

test("lists the order afterwards", async ({ checkoutPage, shopper }) => {
  await checkoutPage.findDelivery("AB1 2CD");
  await checkoutPage.chooseService("Standard");
  await checkoutPage.chooseDate(daysFromNow(7));
  await checkoutPage.placeOrder();
  await expect(shopper.getByRole("heading", { level: 1 })).toHaveText("Thank you");
  await shopper.getByRole("link", { name: "Orders" }).click();
  await expect(shopper.getByRole("list", { name: "Orders" }).getByRole("listitem")).toHaveCount(1);
});

test("shows the prices for the postcode asked about last", async ({ checkoutPage, shopper }) => {
  const answers = Promise.all(["ZE1 0AA", "AB1 2CD"].map((postcode) => checkoutPage.answerFor(postcode)));
  await checkoutPage.findDelivery("ZE1 0AA");
  await checkoutPage.findDelivery("AB1 2CD");
  await answers;
  await expect(shopper.getByText("Standard, ")).toHaveText("Standard, $4.90");
});

test("won't deliver today", async ({ checkoutPage }) => {
  await checkoutPage.findDelivery("AB1 2CD");
  await checkoutPage.chooseService("Standard");
  await checkoutPage.chooseDate(daysFromNow(0));
  await checkoutPage.placeOrder();
  await expect(checkoutPage.message).toHaveText("Choose a delivery date after today.");
});
