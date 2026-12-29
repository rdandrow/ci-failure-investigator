import { expect, test } from "./fixtures.ts";

test("signs in with the right password", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("demo@shop.example");
  await page.getByLabel("Password").fill("demo-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
});

test("says so when the password is wrong", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("demo@shop.example");
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("That email and password don't match.");
});

test("the demo account's cart starts empty", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("demo@shop.example");
  await page.getByLabel("Password").fill("demo-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("link", { name: "Cart" }).click();
  await expect(page.getByText("Your cart is empty.")).toBeVisible();
});
