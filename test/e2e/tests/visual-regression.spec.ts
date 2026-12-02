import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { dismissGettingReady, PERSONA_COOKIE, unique } from "./hub";

const PERSONA = unique("visual-regression");

async function expectNoViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations).toEqual([]);
}

test.describe("visual regression tool @regression", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await context.addCookies([{ name: PERSONA_COOKIE, value: PERSONA, url: baseURL! }]);
  });

  test("should start a verification from the plus menu and find it again on the tool's page @regression", async ({ page }) => {
    const tool = await page.request.get("/assistant/visual-regression");
    // The Assistant, and the tool with it, is not found where virtual agents are off.
    test.skip(tool.status() === 404, "the Assistant runs on a virtual agent, which is off on this deployment");

    await page.goto("/assistant");
    await dismissGettingReady(page);
    await page.getByRole("button", { name: "Workflows" }).click();
    await page.getByRole("menuitem", { name: /Visual regression tool/ }).click();
    await page.waitForURL(/\/assistant\/visual-regression$/);
    await expect(page.getByRole("heading", { level: 1, name: "Visual regression tool" })).toBeVisible();
    await expect(page.getByText("Start a new visual regression verification or find an existing one")).toBeVisible();
    await expectNoViolations(page);

    await page.getByRole("link", { name: "Start a new verification" }).first().click();
    await page.waitForURL(/\/assistant\/visual-regression\/new$/);
    await expect(page.getByRole("heading", { name: "Step 1 of 3: Verification" })).toBeVisible();
    await expectNoViolations(page);

    const name = `E2E ${unique("verification")}`;
    await page.getByLabel("Verification name").fill(name);
    await page.getByLabel("Address of the reference service").fill("https://pip-frontend.test.platform.hmcts.net");
    await page.getByLabel("Address of the new service").fill("https://cath.aat.platform.hmcts.net");
    await page.getByLabel("One list type").check();
    await page.getByRole("textbox", { name: "List type" }).fill("CIVIL_DAILY_CAUSE_LIST");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Step 2 of 3: People and settings" })).toBeVisible();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Step 3 of 3: Check and create" })).toBeVisible();
    await page.getByRole("button", { name: "Create verification" }).click();

    await expect(page.getByRole("heading", { name: "Verification started" })).toBeVisible();
    await page.getByRole("link", { name: "Go to verification" }).click();
    await page.waitForURL(/\/assistant\/visual-regression\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByText("List type: CIVIL_DAILY_CAUSE_LIST")).toBeVisible();
    await expectNoViolations(page);

    await page.getByRole("link", { name: "Runs" }).click();
    await expect(page.getByText("No runs yet.")).toBeVisible();

    await page.goto("/assistant/visual-regression");
    await expect(page.getByRole("table", { name: "Your verifications" }).getByRole("link", { name })).toBeVisible();
  });
});
