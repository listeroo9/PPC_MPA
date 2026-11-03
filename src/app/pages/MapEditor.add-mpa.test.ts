import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

test("Add MPA Record opens the restored Manual Encoded Entry form", { timeout: 90_000 }, async () => {
  const vite = await createServer({
    configFile: resolve(process.cwd(), "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

  try {
    await vite.listen();
    const address = vite.httpServer?.address();
    assert.ok(address && typeof address !== "string", "Vite did not expose a TCP address");

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await context.addInitScript(() => {
      sessionStorage.setItem("mpa_auth_refresh", "manual-mpa-page-test-refresh");
    });
    const page = await context.newPage();

    await page.route("**/api/v1/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      let body: unknown = {};
      let status = 200;

      if (pathname.endsWith("/auth/refresh/")) {
        body = { access: "manual-mpa-page-test-access", refresh: "manual-mpa-page-test-refresh" };
      } else if (pathname.endsWith("/auth/me/")) {
        body = {
          id: "manual-mpa-page-test-admin",
          email: "admin@example.test",
          name: "Test Admin",
          role: "Admin",
          status: "active",
          mustChangePassword: false,
        };
      } else if (pathname.endsWith("/mpas/")) {
        body = { count: 0, next: null, previous: null, results: [] };
      } else if (pathname.endsWith("/notifications/")) {
        body = {
          count: 0,
          next: null,
          previous: null,
          results: [],
          unreadCount: 0,
        };
      } else {
        status = 404;
        body = { detail: "Not found." };
      }

      await route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });

    await page.goto(`http://127.0.0.1:${address.port}/dashboard/map/edit`);
    const addRecordButton = page.getByRole("button", { name: "Add MPA Record" });
    await addRecordButton.waitFor({ state: "visible" });
    await addRecordButton.click();

    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    await page.getByText("Manual encoded entry", { exact: true }).waitFor();
    for (const heading of [
      "A. MPA BASIC INFORMATION",
      "B. LEGAL BASIS",
      "C. BOUNDARY COORDINATES",
      "D. AREA AND CLASSIFICATION",
      "E. PERMITTED / ALLOWED ACTIVITIES",
      "F. PROHIBITED ACTIVITIES",
      "G. RESTRICTIONS / CONDITIONS",
      "H. PENALTIES / FINES",
    ]) {
      assert.equal(await page.getByRole("heading", { name: heading, exact: true }).count(), 1, heading);
    }

    for (const label of [
      "Add row",
      "Add Activity",
      "Add Prohibited Activity",
      "Add Restriction",
      "Add Penalty",
      "Cancel",
      "Save MPA",
    ]) {
      assert.ok(await page.getByRole("button", { name: label }).isVisible(), label);
    }

    const mpaName = page.getByRole("textbox", { name: "MPA Name / Complete Name" });
    await mpaName.fill("Nested icon UI test MPA");
    await page.getByRole("button", { name: "Add Prohibited Activity" }).click();
    await page.getByRole("button", { name: /Select icon/ }).click();
    await page.getByRole("heading", { name: "Prohibited Icons" }).waitFor();
    assert.ok(await page.getByRole("button", { name: "Icon Library" }).isVisible());
    assert.ok(await page.getByRole("button", { name: /No Anchoring prohibited/ }).isVisible());
    assert.equal(await page.getByRole("heading", { name: "Create MPA record" }).count(), 0);

    await page.getByRole("button", { name: "Icon Library" }).click();
    await page.getByRole("heading", { name: "Icon Library" }).waitFor();
    const iconLibrary = page.getByRole("dialog", { name: "Icon Library" });
    assert.ok(await iconLibrary.getByText("Reusable icons for permitted and prohibited activities.").isVisible());
    assert.ok(await iconLibrary.getByRole("button", { name: "Add Icon" }).isVisible());
    assert.ok(await iconLibrary.getByText("Bundled", { exact: true }).first().isVisible());
    assert.ok(await iconLibrary.getByRole("button", { name: "Edit", exact: true }).first().isVisible());
    assert.ok(await iconLibrary.getByRole("button", { name: "Delete", exact: true }).first().isVisible());

    const search = iconLibrary.getByRole("textbox", { name: "Search icon library" });
    await search.fill("anchoring");
    assert.ok(await iconLibrary.getByText("No Anchoring", { exact: true }).isVisible());
    assert.equal(await iconLibrary.getByText("No Construction", { exact: true }).count(), 0);
    await search.fill("");
    await iconLibrary.getByRole("combobox", { name: "Filter icon library" }).click();
    await page.getByRole("option", { name: "Allowed", exact: true }).click();
    assert.ok(await iconLibrary.getByText("No icons match this filter.").isVisible());
    await iconLibrary.getByRole("combobox", { name: "Filter icon library" }).click();
    await page.getByRole("option", { name: "Prohibited", exact: true }).click();
    assert.ok(await iconLibrary.getByText("No Anchoring", { exact: true }).isVisible());

    await iconLibrary.getByRole("button", { name: "Edit", exact: true }).first().click();
    await page.getByRole("heading", { name: "Edit Icon" }).waitFor();
    assert.ok(await page.getByRole("tab", { name: "Prohibited" }).isVisible());
    assert.ok(await page.getByRole("textbox", { name: "Icon Name" }).isVisible());
    assert.ok(await page.getByLabel("Icon Image").isVisible());
    assert.ok(await page.getByRole("button", { name: "Save Icon" }).isDisabled());
    assert.ok(await page.getByText(/Icon storage is not available yet/).isVisible());
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("heading", { name: "Icon Library" }).waitFor();

    await iconLibrary.getByRole("button", { name: "Delete", exact: true }).first().click();
    await page.getByRole("heading", { name: "Delete icon?" }).waitFor();
    assert.ok(await page.getByText("Bundled system icons are protected and cannot be deleted.").isVisible());
    await page.getByRole("button", { name: "Cancel" }).click();

    await iconLibrary.getByRole("button", { name: "Add Icon" }).click();
    await page.getByRole("heading", { name: "Add Icon" }).waitFor();
    assert.ok(await page.getByText("Manage a reusable activity icon for ordinance entries.").isVisible());
    assert.ok(await page.getByText("PNG, JPEG, WebP, or GIF; maximum 5 MB.").isVisible());
    assert.ok(await page.getByRole("tab", { name: "Allowed" }).isVisible());
    await page.getByRole("textbox", { name: "Icon Name" }).fill("New local icon preview");
    const imageInput = page.getByLabel("Icon Image");
    await imageInput.setInputFiles({
      name: "unsupported.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not an image"),
    });
    assert.ok(await page.getByRole("alert").getByText("Choose a PNG, JPEG, WebP, or GIF image.").isVisible());
    await imageInput.setInputFiles({
      name: "preview.png",
      mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pWQAAAAASUVORK5CYII=", "base64"),
    });
    assert.ok(await page.getByText("Selected file: preview.png").isVisible());
    assert.ok(await page.getByRole("button", { name: "Save Icon" }).isDisabled());
    await page.getByRole("button", { name: "Cancel" }).click();
    await iconLibrary.waitFor({ state: "visible" });

    await iconLibrary.getByRole("button", { name: "Close" }).click();
    await page.getByRole("heading", { name: "Prohibited Icons" }).waitFor();
    await page.getByRole("button", { name: /No Anchoring prohibited/ }).click();
    assert.equal(await mpaName.inputValue(), "Nested icon UI test MPA");
    assert.ok(await page.getByRole("textbox", { name: "Prohibited activity 1 name" }).isVisible());
    assert.ok(await page.getByRole("button", { name: /No Anchoring/ }).isVisible());
    assert.equal(await page.getByRole("heading", { name: "Prohibited Icons" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Create MPA record" }).count(), 0);
  } finally {
    await browser?.close();
    await vite.close();
  }
});
