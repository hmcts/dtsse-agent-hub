import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { asPersona, sendActions, unique } from "./hub";

test.describe("action log @regression", () => {
  test("should show a person their own actions, expandable to their input, with no person filter @regression", async ({ browser, baseURL, request }) => {
    const persona = unique("actor");
    const marker = unique("marker");
    const sent = await sendActions(request, persona, [
      { tool: "Bash", summary: `run ${marker}`, input: { command: `echo ${marker}` } },
      { tool: "Edit", summary: `failed ${marker}`, error: true }
    ]);
    test.skip(!sent, "this deployment checks real agent tokens, so the suite cannot send actions");

    const context = await asPersona(browser, persona, baseURL!);
    try {
      const page = await context.newPage();
      await page.goto("/hub/actions");

      await expect(page.getByRole("heading", { level: 1, name: "Action log" })).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Person" })).toHaveCount(0);
      await expect(page.getByRole("columnheader", { name: "Person" })).toBeVisible();
      await expect(page.getByRole("row", { name: new RegExp(`Edit.*Error.*failed ${marker}`) })).toBeVisible();

      await page.getByText(`run ${marker}`).click();
      await expect(page.getByText(`"command": "echo ${marker}"`)).toBeVisible();

      await page.getByLabel("Search tool, summary or repo").fill(`failed ${marker}`);
      await page.getByRole("button", { name: "Apply filters" }).click();
      await expect(page).toHaveURL(/q=failed/);
      await expect(page.getByText(`failed ${marker}`)).toBeVisible();
      await expect(page.getByText(`run ${marker}`)).toHaveCount(0);

      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(results.violations).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("should keep a person to their own actions when the address names someone else @regression", async ({ browser, baseURL, request }) => {
    const mine = unique("mine");
    const theirs = unique("theirs");
    const marker = unique("marker");
    const sent =
      (await sendActions(request, mine, [{ tool: "Bash", summary: `mine ${marker}` }])) &&
      (await sendActions(request, theirs, [{ tool: "Bash", summary: `theirs ${marker}` }]));
    test.skip(!sent, "this deployment checks real agent tokens, so the suite cannot send actions");

    const context = await asPersona(browser, mine, baseURL!);
    try {
      const page = await context.newPage();
      await page.goto(`/hub/actions?person=dev-${theirs}&q=${marker}`);

      await expect(page.getByText(`mine ${marker}`)).toBeVisible();
      await expect(page.getByText(`theirs ${marker}`)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("should let a reader see everyone's actions and pick one person @regression", async ({ browser, baseURL, request }) => {
    const reader = unique("action-log-reader");
    const other = unique("other");
    const marker = unique("marker");
    const sent =
      (await sendActions(request, reader, [{ tool: "Bash", summary: `reader ${marker}` }])) &&
      (await sendActions(request, other, [{ tool: "Read", summary: `other ${marker}` }]));
    test.skip(!sent, "this deployment checks real agent tokens, so the suite cannot send actions");

    const context = await asPersona(browser, reader, baseURL!);
    try {
      const page = await context.newPage();
      await page.goto(`/hub/actions?q=${marker}`);

      // The subtitle renders ahead of the person picker's Suspense boundary, so it says at once whether this is a reader.
      await expect(page.getByRole("heading", { level: 1, name: "Action log" })).toBeVisible();
      const isReader = (await page.getByText(/^What agents ran,/).count()) > 0;
      test.skip(!isReader, "this deployment is a production build, where no development persona is a reader of the action log");
      await expect(page.getByText(`reader ${marker}`)).toBeVisible();
      await expect(page.getByText(`other ${marker}`)).toBeVisible();

      await page.getByRole("combobox", { name: "Person" }).fill(other);
      await page.getByRole("option", { name: new RegExp(`Dev ${other}`) }).click();
      await page.getByRole("button", { name: "Apply filters" }).click();

      await expect(page).toHaveURL(new RegExp(`person=dev-${other}`));
      await expect(page.getByText(`other ${marker}`)).toBeVisible();
      await expect(page.getByText(`reader ${marker}`)).toHaveCount(0);

      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(results.violations).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
