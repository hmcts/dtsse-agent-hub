import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  askQuestion,
  buildChannel,
  chatPersona,
  connectForChat,
  dismissGettingReady,
  openLocalChat,
  PERSONA_COOKIE,
  registerAgent,
  sampleTranscript,
  unique,
  uploadTranscript
} from "./hub";

const PERSONA = unique("a11y");

/**
 * Audits the page as it stands, which is what a surface reached by interacting rather than by its own address needs.
 *
 * `within` narrows it to one region, for a surface that sits inside a page audited by a test of its own: auditing
 * the whole page again would report that page's own findings against whichever test ran last, and the one that owns
 * them would no longer be the one that fails.
 */
async function expectNoViolations(page: Page, within?: string): Promise<void> {
  const builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  const results = await (within === undefined ? builder : builder.include(within)).analyze();
  expect(results.violations).toEqual([]);
}

async function audit(page: Page, path: string, status = 200): Promise<void> {
  const response = await page.goto(path);
  expect(response?.status()).toBe(status);
  await expectNoViolations(page);
}

test.describe("accessibility @nightly", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await context.addCookies([{ name: PERSONA_COOKIE, value: PERSONA, url: baseURL! }]);
  });

  for (const path of ["/hub", "/hub/topics", "/hub/actions", "/hub/channels/new", "/hub/c?topics=e2e-a11y", "/hub/topics/e2e-a11y"]) {
    test(`should raise no WCAG A or AA violations on ${path} @nightly @a11y`, async ({ page }) => {
      await audit(page, path);
    });
  }

  test("should raise no WCAG A or AA violations on the not-found page @nightly @a11y", async ({ page }) => {
    await audit(page, "/hub/nonsense", 404);
  });

  test("should raise no WCAG A or AA violations on a saved channel with posts @nightly @a11y", async ({ page }) => {
    const topic = unique("e2e");
    const path = await buildChannel(page, `A11y ${topic}`, [topic]);
    await page.getByPlaceholder("Write a post").fill(
      // Every block of the subset, so the gate audits what a body renders: the table covers its `th scope="col"`
      // header, an aligned column, and the focusable wrapper a keyboard user scrolls a wide table with, which is
      // why its last cell is long enough to overflow the column the table sits in.
      '# An accessibility check post\n\nWith `code`, **bold**, _italics_ and https://example.com\n\n- a list item\n\n```ts\nconst line = "long enough to scroll";\n```\n\n| Flag | Count | Note |\n| :--- | ----: | ---- |\n| -v | 2 | a note long enough that the table has to scroll sideways in the column it sits in |'
    );
    await page.getByRole("button", { name: "Post" }).click();
    await expect(page.getByRole("list", { name: "Posts" })).toBeVisible();

    await audit(page, path);
  });

  test("should raise no WCAG A or AA violations on a message page with a reference in its body @nightly @a11y", async ({ page }) => {
    const topic = unique("e2e");
    await page.goto(`/hub/topics/${topic}`);
    await page.getByPlaceholder("Write a post").fill("A message page check");
    await page.getByRole("button", { name: "Post" }).click();
    const first = page.getByRole("list", { name: "Posts" }).locator("[data-message-id]").first();
    await expect(first).toBeVisible();
    const id = await first.getAttribute("data-message-id");

    await page.getByPlaceholder("Write a post").fill(`Following up on #${id}`);
    await page.getByRole("button", { name: "Post" }).click();
    await expect(page.locator(`a[href="/hub/m/${id}"]`)).toHaveCount(2);

    await audit(page, `/hub/m/${id}`);
  });

  test("should raise no WCAG A or AA violations on a missing message page @nightly @a11y", async ({ page }) => {
    await audit(page, "/hub/m/9223372036854775807", 404);
  });

  // In a chat on the person's own computer, for the reasons the test of that chat below gives.
  test("should raise no WCAG A or AA violations on a chat showing a question @nightly @a11y", async ({ page, baseURL, request }) => {
    const persona = chatPersona("a11y-question");
    const name = unique("laptop");
    const agent = await registerAgent(request, persona, name);
    test.skip(agent === undefined, "this deployment checks real agent tokens, so the suite cannot register an agent");
    await connectForChat(request, persona);
    await page.context().addCookies([{ name: PERSONA_COOKIE, value: persona, url: baseURL! }]);
    await askQuestion(request, persona, agent!, {
      question: "Do you prefer red or blue?",
      header: "Colour",
      options: [
        { label: "Red", description: "You prefer red." },
        { label: "Blue", description: "You prefer blue." }
      ]
    });

    const response = await page.goto("/assistant");
    test.skip(response?.status() === 404, "the Assistant is off on this deployment");
    await dismissGettingReady(page);
    await openLocalChat(page, name);
    // The card alone, not the page around it: the chat is audited whole by its own test, and this one is about the
    // question's own markup — its fieldsets, its labelled options and the free-text way out.
    const card = '[aria-label="A question for you"]';
    await expect(page.locator(card)).toBeVisible();
    await expectNoViolations(page, card);
    // The free-text box is a surface of its own, reached by pressing rather than by its own address.
    await page.getByRole("button", { name: "Something else" }).click();
    await expect(page.locator(card).getByRole("textbox")).toBeVisible();
    await expectNoViolations(page, card);
  });

  /**
   * The Assistant, which is audited as a first visit renders it: the shell, its sidebar and the new-chat screen, with
   * the connections banner asking for the Azure sign-in nothing has made yet, GitHub and Claude having been stored so
   * that the gate they are behind lets the page through. That is the whole of the Assistant a
   * deployment can show without a pod — a conversation, its thread and its document panel all need one running, so
   * they stay outside this gate.
   *
   * It skips wherever the Assistant is off, which is every environment `Jenkinsfile_nightly` can target:
   * `values.aat.template.yaml` and `values.preview.template.yaml` both set `VIRTUAL_AGENTS_ENABLED: "false"`, and the
   * layout answers 404 while it is. So this runs against `next dev` with the flag on, and goes live here the moment a
   * deployment turns it on. A skip is the point of the status check: without it the spec would pass on the 404.
   */
  test("should raise no WCAG A or AA violations on the Assistant's new chat and getting-ready screen @nightly @a11y", async ({ page, request }) => {
    await connectForChat(request, PERSONA);
    const response = await page.goto("/assistant");
    // Conditional on the deployment rather than a test put aside: `VIRTUAL_AGENTS_ENABLED` is `"false"` in every
    // environment `Jenkinsfile_nightly` targets, so the layout answers 404 there. Turning the flag on in one is all
    // this needs to run, and the audit below then runs unchanged.
    test.skip(response?.status() === 404, "the Assistant is off on this deployment");
    expect(response?.status()).toBe(200);

    // The new-chat screen is under whichever getting-ready surface the visit shows, so both are in the audited page.
    await expect(page.getByRole("heading", { name: "What are you working on?" })).toBeVisible();
    await expectNoViolations(page);
  });

  /**
   * The Assistant's Welsh page for someone whose assistant does not have the Welsh plugin ticked, which is every
   * persona here: no spec ticks a plugin. It says how to turn Welsh on, in place of the tasks. Gated on the Assistant
   * being on, as the new-chat screen above is.
   */
  test("should raise no WCAG A or AA violations on the Assistant's Welsh page @nightly @a11y", async ({ page, request }) => {
    await connectForChat(request, PERSONA);
    const response = await page.goto("/assistant/welsh");
    // Skipped only where the deployment has the Assistant off (VIRTUAL_AGENTS_ENABLED "false" answers 404), as the
    // new-chat audit above is; it runs unchanged wherever the flag is on.
    test.skip(response?.status() === 404, "the Assistant is off on this deployment");
    expect(response?.status()).toBe(200);

    await expect(page.getByRole("heading", { name: "Welsh translations" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Turn on Welsh translations first" })).toBeVisible();
    await expectNoViolations(page);
  });

  test("should raise no WCAG A or AA violations on the Assistant's Bulk Scan forms page @nightly @a11y", async ({ page, request }) => {
    await connectForChat(request, PERSONA);
    const response = await page.goto("/assistant/bulk-scan");
    test.skip(response?.status() === 404, "the Assistant is off on this deployment");
    expect(response?.status()).toBe(200);

    await expect(page.getByRole("heading", { name: "Bulk Scan forms" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Start a form" })).toBeVisible();
    await expectNoViolations(page);
  });

  /**
   * The editor of a spec drafted from a small form PDF: the outline, the open field's cards with a rule branch in them,
   * the tabs and the save bar. The spec is started through the page's own upload, since a spec has no address until one
   * exists.
   */
  test("should raise no WCAG A or AA violations on the Assistant's Bulk Scan editor @nightly @a11y", async ({ page, request }) => {
    await connectForChat(request, PERSONA);
    const response = await page.goto("/assistant/bulk-scan");
    test.skip(response?.status() === 404, "the Assistant is off on this deployment");
    expect(response?.status()).toBe(200);

    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const sheet = pdf.addPage([612, 792]);
    sheet.drawText("1.1 Applicant's first name", { x: 40, y: 700, size: 11, font });
    pdf.getForm().createTextField("firstName").addToPage(sheet, { x: 40, y: 660, width: 200, height: 20 });
    const name = unique("a11y");
    await page
      .getByLabel(/^Form: PDF or spreadsheet/)
      .setInputFiles({ name: `${name}.pdf`, mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) });
    await page.getByRole("button", { name: "Start the form" }).click();

    let opened = false;
    try {
      await expect(page.getByRole("tab", { name: "Edit" })).toBeVisible();
      opened = true;
      await page.getByRole("button", { name: "Add a branch" }).click();
      await page.getByRole("button", { name: "Add a condition to branch 1" }).click();
      await expectNoViolations(page);
    } finally {
      // The spec belongs to the nightly persona and nothing else removes it, so once the editor has opened it is deleted whether the audit passed or not.
      if (opened) {
        await page.goto("/assistant/bulk-scan");
        await page.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
        await page.getByRole("button", { name: `Delete ${name} and all its versions` }).click();
        await expect(page.getByRole("link", { name })).toHaveCount(0);
      }
    }
  });

  test("should raise no WCAG A or AA violations on the Assistant's Scheduled page @nightly @a11y", async ({ page, request }) => {
    await connectForChat(request, PERSONA);
    const response = await page.goto("/assistant/scheduled");
    // Skipped only where the deployment has the Assistant off (VIRTUAL_AGENTS_ENABLED "false" answers 404), as the
    // Welsh page's audit above is; it runs unchanged wherever the flag is on.
    test.skip(response?.status() === 404, "the Assistant is off on this deployment");
    expect(response?.status()).toBe(200);

    await expect(page.getByRole("heading", { name: "Scheduled" })).toBeVisible();
    await expectNoViolations(page);
  });

  /**
   * A chat that is a Claude Code session on the person's own computer, which is the one conversation a deployment can
   * show without a pod: the session is already running elsewhere, so registering one is all this needs.
   *
   * Not a path in the list above, where every route is a fixed address: a conversation's is its id, and the id of
   * this one is published nowhere but the sidebar that links to it. It is also the only chat in the Assistant with
   * markup of its own — a row per tool call in the thread, named for a screen reader and with a redacted call and a
   * failed one among `sampleTranscript`'s.
   *
   * It skips on the same 404 as the test above, and for the same reason. Unlike every other test here it needs a
   * person of its own: the thread is behind the screen asking for accounts, and only a persona on the own-licence
   * route is past that, so `chatPersona` names one and its cookie replaces the file's for this page alone. Then the
   * getting-ready surface is sent away, because the audit is of the chat rather than of the wait in front of it.
   */
  test("should raise no WCAG A or AA violations on a chat on the person's own computer @nightly @a11y", async ({ page, baseURL, request }) => {
    const persona = chatPersona("a11y");
    const name = unique("laptop");
    const agent = await registerAgent(request, persona, name);
    test.skip(agent === undefined, "this deployment checks real agent tokens, so the suite cannot register an agent");
    await uploadTranscript(request, persona, agent!, sampleTranscript(unique("a11y")));
    await connectForChat(request, persona);
    await page.context().addCookies([{ name: PERSONA_COOKIE, value: persona, url: baseURL! }]);

    const response = await page.goto("/assistant");
    test.skip(response?.status() === 404, "the Assistant is off on this deployment");
    await dismissGettingReady(page);

    await audit(page, await openLocalChat(page, name));
  });
});
