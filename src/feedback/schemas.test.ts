import { describe, expect, it, vi } from "vitest";
import {
  MAX_DEMO_BYTES,
  MAX_DEMO_GO_LIVE,
  MAX_DEMO_GO_LIVE_LINE,
  MAX_DEMO_IMAGES_PER_STEP,
  MAX_DEMO_SECTIONS,
  MAX_DEMO_STEPS,
  MAX_RECORDING_MS,
  MAX_SEGMENT_BYTES
} from "./limits.ts";
import {
  addScenarioBody,
  addScenarioGroupBody,
  completeFeedbackRecordingBody,
  createFeedbackProjectBody,
  createFeedbackThreadBody,
  feedbackLinkBody,
  feedbackMembersBody,
  feedbackReplyBody,
  feedbackSettingsBody,
  feedbackSignInOriginsBody,
  feedbackUploadBody,
  issueLines,
  MAX_PAGE_TITLE,
  pagePath,
  patchFeedbackThreadBody,
  renameScenarioGroupBody,
  scenarioDemo,
  scenarioImportBody,
  scenarioRecipe,
  startFeedbackRecordingBody,
  targetUrl,
  updateScenarioBody
} from "./schemas.ts";

const ANCHOR = {
  selector: "main > form button.govuk-button",
  text: "Continue",
  tag: "button",
  rect: { x: 10, y: 20.5, width: 120, height: 40 },
  viewport: { width: 1280, height: 800 }
};
const RECORDING = "5b0e8f0c-2d1f-4c8e-9a2b-6f4c1d2e3a4b";

describe("targetUrl", () => {
  it("should accept an https address", () => {
    expect(targetUrl.parse(" https://proto.herokuapp.com/start?x=1 ")).toBe("https://proto.herokuapp.com/start?x=1");
  });

  it.each([
    ["http", "http://proto.example"],
    ["not a URL", "proto.example"],
    ["carrying credentials", "https://user:pass@proto.example/"],
    ["another scheme", "javascript:alert(1)"]
  ])("should refuse an address that is %s", (_label, value) => {
    expect(targetUrl.safeParse(value).success).toBe(false);
  });

  it("should accept an http address when private targets are allowed, as on a developer's machine", () => {
    vi.stubEnv("FEEDBACK_ALLOW_PRIVATE_TARGETS", "true");
    vi.stubEnv("NODE_ENV", "development");
    try {
      expect(targetUrl.parse("http://localhost:4100/")).toBe("http://localhost:4100/");
      expect(targetUrl.safeParse("http://user:pass@localhost:4100/").success).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("should refuse an http address in production whatever FEEDBACK_ALLOW_PRIVATE_TARGETS says", () => {
    vi.stubEnv("FEEDBACK_ALLOW_PRIVATE_TARGETS", "true");
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(targetUrl.safeParse("http://localhost:4100/").success).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("pagePath", () => {
  it("should accept a root-relative path with a query", () => {
    expect(pagePath.parse("/start?step=2")).toBe("/start?step=2");
  });

  it.each([
    ["relative", "start"],
    ["protocol-relative", "//evil.example/"],
    ["with a newline", "/a\nb"],
    ["empty", ""]
  ])("should refuse a path that is %s", (_label, value) => {
    expect(pagePath.safeParse(value).success).toBe(false);
  });
});

describe("feedbackLinkBody", () => {
  it("should parse to the store's input with no version when none is given", () => {
    expect(feedbackLinkBody.parse({ label: " Start ", url: "https://proto.example/" })).toEqual({
      label: "Start",
      targetUrl: "https://proto.example/",
      prototypeVersion: null
    });
  });

  it("should refuse a label over 80 characters", () => {
    expect(feedbackLinkBody.safeParse({ label: "x".repeat(81), url: "https://proto.example/" }).success).toBe(false);
  });
});

describe("createFeedbackProjectBody", () => {
  it("should fill the defaults when only a name and a link are given", () => {
    expect(createFeedbackProjectBody.parse({ name: "Claims", links: [{ label: "v1", url: "https://proto.example/", prototype_version: "1.2" }] })).toEqual({
      name: "Claims",
      links: [{ label: "v1", targetUrl: "https://proto.example/", prototypeVersion: "1.2" }],
      memberOids: [],
      maskInputs: false,
      retentionDays: 90
    });
  });

  it("should keep the team, masking and retention when they are given", () => {
    const parsed = createFeedbackProjectBody.parse({
      name: "Claims",
      links: [{ label: "v1", url: "https://proto.example/" }],
      member_oids: ["oid-a"],
      mask_inputs: true,
      retention_days: 30
    });

    expect(parsed).toMatchObject({ memberOids: ["oid-a"], maskInputs: true, retentionDays: 30 });
  });

  it.each([
    ["no links", { name: "Claims", links: [] }],
    ["a retention over a year", { name: "Claims", links: [{ label: "v1", url: "https://proto.example/" }], retention_days: 366 }],
    ["an unknown field", { name: "Claims", links: [{ label: "v1", url: "https://proto.example/" }], owner_oid: "x" }]
  ])("should refuse a project with %s", (_label, body) => {
    expect(createFeedbackProjectBody.safeParse(body).success).toBe(false);
  });
});

describe("feedbackMembersBody", () => {
  it("should parse the team", () => {
    expect(feedbackMembersBody.parse({ member_oids: ["oid-a", "oid-b"] })).toEqual({ memberOids: ["oid-a", "oid-b"] });
  });
});

describe("feedbackSettingsBody", () => {
  it("should parse only what is changed", () => {
    expect(feedbackSettingsBody.parse({ mask_inputs: true })).toEqual({ name: undefined, maskInputs: true, retentionDays: undefined });
    expect(feedbackSettingsBody.parse({ name: "New", retention_days: 7 })).toEqual({ name: "New", maskInputs: undefined, retentionDays: 7 });
  });

  it("should refuse a change of nothing", () => {
    expect(feedbackSettingsBody.safeParse({}).success).toBe(false);
  });
});

describe("feedbackSignInOriginsBody", () => {
  it("should parse the list, trimmed", () => {
    expect(feedbackSignInOriginsBody.parse({ sign_in_origins: [" https://idam.example.com "] })).toEqual({ signInOrigins: ["https://idam.example.com"] });
    expect(feedbackSignInOriginsBody.parse({ sign_in_origins: [] })).toEqual({ signInOrigins: [] });
  });

  it.each([
    ["more than ten", { sign_in_origins: Array.from({ length: 11 }, (_, index) => `https://idam${index}.example.com`) }],
    ["a blank entry", { sign_in_origins: [" "] }],
    ["an unknown field", { sign_in_origins: [], other: 1 }]
  ])("should refuse %s", (_label, body) => {
    expect(feedbackSignInOriginsBody.safeParse(body).success).toBe(false);
  });
});

describe("createFeedbackThreadBody", () => {
  it("should parse a thread with no snapshot or recording", () => {
    expect(createFeedbackThreadBody.parse({ page_path: "/start", anchor: ANCHOR, body: " Hard to find " })).toEqual({
      pagePath: "/start",
      pageTitle: null,
      anchor: ANCHOR,
      body: "Hard to find",
      snapshot: false,
      recordingId: null,
      offsetMs: null,
      scenarioId: null
    });
  });

  it("should keep the scenario the thread was raised on, and refuse one that is not a uuid", () => {
    const base = { page_path: "/", anchor: ANCHOR, body: "x" };

    expect(createFeedbackThreadBody.parse({ ...base, scenario_id: RECORDING }).scenarioId).toBe(RECORDING);
    expect(createFeedbackThreadBody.safeParse({ ...base, scenario_id: "nope" }).success).toBe(false);
  });

  it("should keep the page's title with its whitespace run together", () => {
    const parsed = createFeedbackThreadBody.parse({ page_path: "/", page_title: "  What is the\n address?  – GOV.UK ", anchor: ANCHOR, body: "x" });

    expect(parsed.pageTitle).toBe("What is the address? – GOV.UK");
  });

  it("should treat a blank page title as none, and cut a long one", () => {
    expect(createFeedbackThreadBody.parse({ page_path: "/", page_title: "   ", anchor: ANCHOR, body: "x" }).pageTitle).toBeNull();
    expect(createFeedbackThreadBody.parse({ page_path: "/", page_title: "t".repeat(500), anchor: ANCHOR, body: "x" }).pageTitle).toHaveLength(MAX_PAGE_TITLE);
    expect(createFeedbackThreadBody.parse({ page_path: "/", page_title: "t".repeat(5000), anchor: ANCHOR, body: "x" }).pageTitle).toHaveLength(MAX_PAGE_TITLE);
  });

  it("should keep the recording and its offset when both are given", () => {
    const parsed = createFeedbackThreadBody.parse({ page_path: "/", anchor: ANCHOR, body: "x", snapshot: true, recording_id: RECORDING, offset_ms: 1500 });

    expect(parsed).toMatchObject({ snapshot: true, recordingId: RECORDING, offsetMs: 1500 });
  });

  it.each([
    ["a recording with no offset", { recording_id: RECORDING }],
    ["an offset with no recording", { offset_ms: 10 }],
    ["an empty comment", { body: "  " }],
    ["a comment over 10,000 characters", { body: "x".repeat(10_001) }],
    ["an anchor with a negative width", { anchor: { ...ANCHOR, rect: { ...ANCHOR.rect, width: -1 } } }],
    ["an anchor with an upper-case tag", { anchor: { ...ANCHOR, tag: "BUTTON" } }]
  ])("should refuse %s", (_label, change) => {
    expect(createFeedbackThreadBody.safeParse({ page_path: "/", anchor: ANCHOR, body: "x", ...change }).success).toBe(false);
  });
});

describe("feedbackReplyBody", () => {
  it("should trim the reply", () => {
    expect(feedbackReplyBody.parse({ body: " ok " })).toEqual({ body: "ok" });
  });
});

describe("patchFeedbackThreadBody", () => {
  it("should parse a status change", () => {
    expect(patchFeedbackThreadBody.parse({ status: "resolved" })).toEqual({ status: "resolved" });
  });

  it("should parse a re-anchor, with or without a new page", () => {
    expect(patchFeedbackThreadBody.parse({ anchor: ANCHOR })).toEqual({ anchor: ANCHOR, pagePath: undefined });
    expect(patchFeedbackThreadBody.parse({ anchor: ANCHOR, page_path: "/next" })).toEqual({ anchor: ANCHOR, pagePath: "/next" });
  });

  it("should refuse a status and an anchor together, and an unknown status", () => {
    expect(patchFeedbackThreadBody.safeParse({ status: "open", anchor: ANCHOR }).success).toBe(false);
    expect(patchFeedbackThreadBody.safeParse({ status: "closed" }).success).toBe(false);
  });
});

describe("startFeedbackRecordingBody", () => {
  it("should take only the scenario the recording is made on", () => {
    expect(startFeedbackRecordingBody.parse({})).toEqual({ scenarioId: null });
    expect(startFeedbackRecordingBody.parse({ scenario_id: RECORDING })).toEqual({ scenarioId: RECORDING });
    expect(startFeedbackRecordingBody.safeParse({ scenario_id: "nope" }).success).toBe(false);
    expect(startFeedbackRecordingBody.safeParse({ author_oid: "x" }).success).toBe(false);
  });
});

describe("feedbackUploadBody", () => {
  it("should parse a segment, with no page when none is given", () => {
    expect(feedbackUploadBody.parse({ kind: "audio", seq: 0, offset_ms: 0, bytes: 1 })).toEqual({
      kind: "audio",
      seq: 0,
      pagePath: null,
      offsetMs: 0,
      bytes: 1
    });
    expect(feedbackUploadBody.parse({ kind: "replay", seq: 3, page_path: "/a", offset_ms: 30_000, bytes: 900 })).toMatchObject({ pagePath: "/a" });
  });

  it.each([
    ["an unknown kind", { kind: "video" }],
    ["a segment number past the last", { seq: 10_000 }],
    ["an offset past the longest recording", { offset_ms: MAX_RECORDING_MS + 1 }],
    ["more bytes than a segment may hold", { bytes: MAX_SEGMENT_BYTES + 1 }],
    ["no bytes", { bytes: 0 }]
  ])("should refuse %s", (_label, change) => {
    expect(feedbackUploadBody.safeParse({ kind: "audio", seq: 0, offset_ms: 0, bytes: 1, ...change }).success).toBe(false);
  });
});

describe("completeFeedbackRecordingBody", () => {
  it("should parse the duration", () => {
    expect(completeFeedbackRecordingBody.parse({ duration_ms: 61_000 })).toEqual({ durationMs: 61_000 });
  });

  it("should refuse a duration past the longest recording", () => {
    expect(completeFeedbackRecordingBody.safeParse({ duration_ms: MAX_RECORDING_MS + 1 }).success).toBe(false);
  });
});

describe("scenarioRecipe", () => {
  it.each(["target", "uuid", "now"])("should refuse a var or capture named after the built-in %s", (name) => {
    const steps = [{ label: "Go", http: { method: "GET", url: "/" } }];
    expect(scenarioRecipe.safeParse({ vars: { [name]: "x" }, steps, start: "/" }).success).toBe(false);
    expect(scenarioRecipe.safeParse({ steps: [{ ...steps[0], capture: { [name]: { json: "a" } } }], start: "/" }).success).toBe(false);
  });

  const recipe = {
    vars: { user: "{{uuid}}" },
    steps: [
      { label: "Create a case", http: { method: "POST", url: "{{target}}/cases", json: { user: "{{user}}" } }, capture: { caseId: { json: "data.id" } } },
      { label: "Open it", browser: [{ goto: "/cases/{{caseId}}" }, { fill: "#name", value: "Ann" }, { click: "Continue" }, { expect: "h1", text: "Done" }] }
    ],
    start: "/cases/{{caseId}}"
  };

  it("should accept a recipe whose references are all defined", () => {
    expect(scenarioRecipe.parse(recipe)).toEqual(recipe);
  });

  it("should accept every browser action", () => {
    const actions = [
      { goto: "/" },
      { fill: "#a", value: "b" },
      { check: "#c" },
      { select: "#s", value: "x" },
      { click: "Save" },
      { waitFor: "#w" },
      { expect: "h1" }
    ];
    expect(scenarioRecipe.safeParse({ steps: [{ label: "All", browser: actions }], start: "/" }).success).toBe(true);
  });

  it.each([
    ["a step with neither http nor browser", { label: "x" }],
    ["a step with both", { label: "x", http: { method: "GET", url: "/a" }, browser: [{ goto: "/" }] }],
    ["an unknown method", { label: "x", http: { method: "TRACE", url: "/a" } }],
    ["an unknown action", { label: "x", browser: [{ hover: "#a" }] }],
    ["an empty action list", { label: "x", browser: [] }],
    ["an empty label", { label: "", http: { method: "GET", url: "/a" } }],
    ["a capture with two sources", { label: "x", http: { method: "GET", url: "/a" }, capture: { a: { json: "x", url: "y" } } }],
    ["a capture with none", { label: "x", http: { method: "GET", url: "/a" }, capture: { a: {} } }],
    ["a capture with a bad regular expression", { label: "x", browser: [{ goto: "/" }], capture: { a: { url: "(" } } }],
    ["a capture named with a hyphen", { label: "x", http: { method: "GET", url: "/a" }, capture: { "a-b": { json: "x" } } }]
  ])("should refuse %s", (_label, step) => {
    expect(scenarioRecipe.safeParse({ steps: [step], start: "/" }).success).toBe(false);
  });

  it("should refuse no steps and too many", () => {
    const step = { label: "x", http: { method: "GET", url: "/a" } };
    expect(scenarioRecipe.safeParse({ steps: [], start: "/" }).success).toBe(false);
    expect(scenarioRecipe.safeParse({ steps: Array.from({ length: 201 }, () => step), start: "/" }).success).toBe(false);
  });

  it("should refuse a start that is not a path, and a var whose name is not one", () => {
    const steps = [{ label: "x", http: { method: "GET", url: "/a" } }];
    expect(scenarioRecipe.safeParse({ steps, start: "start" }).success).toBe(false);
    expect(scenarioRecipe.safeParse({ steps, start: "//host" }).success).toBe(false);
    expect(scenarioRecipe.safeParse({ steps, start: "/", vars: { "1a": "x" } }).success).toBe(false);
  });

  it("should name each undefined reference and where it is", () => {
    const result = scenarioRecipe.safeParse({ steps: [{ label: "x", http: { method: "GET", url: "/{{nope}}" } }], start: "/{{missing}}" });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => [issue.path.join("."), issue.message])).toEqual([
      ["steps.0.http.url", "{{nope}} is not defined"],
      ["start", "{{missing}} is not defined"]
    ]);
  });

  it("should refuse a recipe over 64 KiB", () => {
    const big = { label: "x", http: { method: "POST", url: "/a", json: { blob: "x".repeat(70 * 1024) } } };
    const result = scenarioRecipe.safeParse({ steps: [big], start: "/" });
    expect(result.error?.issues[0]?.message).toBe("must be at most 64 KiB");
  });
});

describe("scenarioImportBody", () => {
  const recipe = { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/begin" };
  const scenario = { title: "Start a claim", story: "As a landlord", recipe };

  it("should leave absent what an import leaves out, so a merge can tell it from empty", () => {
    const parsed = scenarioImportBody.parse({ groups: [{ title: "Epic", scenarios: [scenario] }] });
    const [first] = parsed.groups[0]?.scenarios ?? [];
    expect(parsed.groups[0]).toMatchObject({ title: "Epic", jiraKey: null });
    expect(first).toEqual({ title: "Start a claim", jiraKey: null, linkLabel: null, story: "As a landlord", recipe });
    expect(first?.background).toBeUndefined();
    expect(first?.acceptanceCriteria).toBeUndefined();
  });

  it("should take a scenario with a key and a recipe alone", () => {
    const parsed = scenarioImportBody.parse({ groups: [{ title: "Epic", scenarios: [{ title: "Bare", jiraKey: "HDPI-2", recipe }] }] });
    expect(parsed.groups[0]?.scenarios[0]?.story).toBeUndefined();
  });

  it("should keep what it is given", () => {
    const parsed = scenarioImportBody.parse({
      groups: [
        {
          title: "Epic",
          jiraKey: "HDPI-1",
          scenarios: [
            {
              ...scenario,
              jiraKey: "HDPI-2",
              linkLabel: "V2",
              background: "Given x",
              acceptanceCriteria: [{ title: "AC1", gherkin: "Given a" }]
            }
          ]
        }
      ]
    });
    expect(parsed.groups[0]?.jiraKey).toBe("HDPI-1");
    expect(parsed.groups[0]?.scenarios[0]).toMatchObject({
      jiraKey: "HDPI-2",
      linkLabel: "V2",
      acceptanceCriteria: [{ title: "AC1", gherkin: "Given a" }]
    });
  });

  it.each([
    ["a bad Jira key", { ...scenario, jiraKey: "hdpi" }],
    ["an empty story", { ...scenario, story: "" }],
    ["an extra field", { ...scenario, extra: 1 }],
    ["a recipe with an undefined reference", { ...scenario, recipe: { ...recipe, start: "/{{x}}" } }]
  ])("should refuse a scenario with %s", (_label, bad) => {
    expect(scenarioImportBody.safeParse({ groups: [{ title: "Epic", scenarios: [bad] }] }).success).toBe(false);
  });

  it("should refuse too many scenarios in all", () => {
    const group = { title: "G", scenarios: Array.from({ length: 100 }, () => scenario) };
    expect(scenarioImportBody.safeParse({ groups: Array.from({ length: 6 }, () => group) }).success).toBe(false);
    expect(scenarioImportBody.safeParse({ groups: Array.from({ length: 5 }, () => group) }).success).toBe(true);
  });
});

describe("updateScenarioBody", () => {
  it("should take any one field", () => {
    expect(updateScenarioBody.parse({ title: "New" })).toEqual({ title: "New" });
    expect(updateScenarioBody.parse({ jiraKey: null })).toEqual({ jiraKey: null });
  });

  it("should refuse an empty change", () => {
    expect(updateScenarioBody.safeParse({}).success).toBe(false);
  });

  it("should check a recipe it is given", () => {
    expect(updateScenarioBody.safeParse({ recipe: { steps: [], start: "/" } }).success).toBe(false);
  });
});

describe("issueLines", () => {
  it("should give each issue with its place, and say how many it left out", () => {
    const result = scenarioImportBody.safeParse({ groups: Array.from({ length: 12 }, () => ({ title: "", scenarios: [] })) });
    const lines = issueLines(result.error as NonNullable<typeof result.error>);
    expect(lines).toHaveLength(11);
    expect(lines[0]).toMatch(/^groups\.0\.title: /);
    expect(lines[10]).toBe("and 2 more");
  });

  it("should leave out the place when the issue is the whole body", () => {
    const result = scenarioImportBody.safeParse("nope");
    expect(issueLines(result.error as NonNullable<typeof result.error>)).toEqual(["Invalid input: expected object, received string"]);
  });
});

describe("scenarioImportBody without a recipe", () => {
  it("should take a story with no recipe as one with no set-up", () => {
    const parsed = scenarioImportBody.parse({ groups: [{ title: "Epic", scenarios: [{ title: "Bare", story: "As a clerk" }] }] });

    expect(parsed.groups[0]?.scenarios[0]?.recipe).toBeNull();
  });

  it("should still refuse a recipe that is not valid", () => {
    expect(scenarioImportBody.safeParse({ groups: [{ title: "Epic", scenarios: [{ title: "Bad", story: "s", recipe: { steps: [] } }] }] }).success).toBe(false);
  });
});

describe("addScenarioGroupBody", () => {
  it("should take a title, a Jira key, or both, and need one of them", () => {
    expect(addScenarioGroupBody.parse({ title: " Claims " })).toEqual({ title: "Claims" });
    expect(addScenarioGroupBody.parse({ jiraKey: "HDPI-1" })).toEqual({ jiraKey: "HDPI-1" });
    expect(addScenarioGroupBody.parse({ title: "Claims", jiraKey: "HDPI-1" })).toEqual({ title: "Claims", jiraKey: "HDPI-1" });
    expect(addScenarioGroupBody.safeParse({}).success).toBe(false);
    expect(addScenarioGroupBody.safeParse({ jiraKey: "nope" }).success).toBe(false);
  });

  it("should name the epic's title in a rename and refuse an empty one", () => {
    expect(renameScenarioGroupBody.parse({ title: " Claims " })).toEqual({ title: "Claims" });
    expect(renameScenarioGroupBody.safeParse({ title: " " }).success).toBe(false);
  });
});

describe("addScenarioBody", () => {
  it("should take a story with only a title and its text", () => {
    expect(addScenarioBody.parse({ title: "Start", story: "As a landlord" })).toEqual({ title: "Start", story: "As a landlord" });
  });

  it("should take a Jira key, a link, background, criteria and a recipe, and refuse a bad one of each", () => {
    const recipe = { steps: [{ label: "Open", browser: [{ goto: "/" }] }], start: "/begin" };
    const full = {
      title: "Start",
      jiraKey: "HDPI-2",
      linkId: "0f8a6a1e-0000-4000-8000-000000000001",
      story: "s",
      background: "b",
      acceptanceCriteria: [{ title: "AC1", gherkin: "Given x" }],
      recipe
    };

    expect(addScenarioBody.parse(full)).toEqual(full);
    expect(addScenarioBody.safeParse({ ...full, linkId: "nope" }).success).toBe(false);
    expect(addScenarioBody.safeParse({ ...full, jiraKey: "nope" }).success).toBe(false);
    expect(addScenarioBody.safeParse({ ...full, story: "" }).success).toBe(false);
    expect(addScenarioBody.safeParse({ ...full, recipe: {} }).success).toBe(false);
  });
});

describe("scenarioDemo", () => {
  const step = { say: "I start on the page that asks when the statement begins.", do: "Enter **1 9 2026** and choose Save and continue" };
  const demo = { sections: [{ steps: [step] }] };

  it("should take one step in one section", () => {
    expect(scenarioDemo.parse(demo)).toEqual(demo);
  });

  it("should take every optional part", () => {
    const full = {
      goLive: ["Sign in before you share your screen"],
      opening: "I am going to show how a landlord builds a rent statement.",
      sections: [
        {
          title: "Main walkthrough",
          steps: [{ ...step, check: "Check it says £2,800.00 before moving on", images: [{ name: "s01-start.png", caption: "The start date" }] }]
        },
        { title: "Only if asked", steps: [{ say: "Weekly rent works the same way." }] }
      ]
    };
    expect(scenarioDemo.parse(full)).toEqual(full);
  });

  it("should refuse a demo with no steps", () => {
    expect(scenarioDemo.safeParse({ sections: [] }).success).toBe(false);
    expect(scenarioDemo.safeParse({ sections: [{ title: "Empty", steps: [] }] }).success).toBe(false);
  });

  it("should refuse a step with neither say nor do", () => {
    expect(scenarioDemo.safeParse({ sections: [{ steps: [{ check: "Check the total" }] }] }).success).toBe(false);
  });

  it("should refuse a field it does not know", () => {
    expect(scenarioDemo.safeParse({ ...demo, notes: "x" }).success).toBe(false);
  });

  it.each([
    ["more sections than allowed", { sections: Array.from({ length: MAX_DEMO_SECTIONS + 1 }, () => ({ steps: [step] })) }],
    ["more steps in all than allowed", { sections: [{ steps: Array.from({ length: MAX_DEMO_STEPS }, () => step) }, { steps: [step] }] }],
    [
      "more pictures in a step than allowed",
      { sections: [{ steps: [{ ...step, images: Array.from({ length: MAX_DEMO_IMAGES_PER_STEP + 1 }, (_, i) => ({ name: `s${i}.png` })) }] }] }
    ],
    ["more go-live lines than allowed", { ...demo, goLive: Array.from({ length: MAX_DEMO_GO_LIVE + 1 }, () => "Sign in") }],
    ["a go-live line too long", { ...demo, goLive: ["x".repeat(MAX_DEMO_GO_LIVE_LINE + 1)] }],
    ["more bytes than allowed", { sections: [{ steps: Array.from({ length: 5 }, () => ({ say: "x".repeat(MAX_DEMO_BYTES / 4) })) }] }]
  ])("should refuse %s", (_label, value) => {
    expect(scenarioDemo.safeParse(value).success).toBe(false);
  });

  it("should take as many steps in all as allowed, across sections", () => {
    const half = Array.from({ length: MAX_DEMO_STEPS / 2 }, () => step);
    expect(scenarioDemo.safeParse({ sections: [{ steps: half }, { steps: half }] }).success).toBe(true);
  });

  it.each(["S01.png", "s01.gif", "s 01.png", "../s01.png", "s01.png/x", "s01", ".png", "s01.PNG", "s_01.png"])("should refuse the picture name %s", (name) => {
    expect(scenarioDemo.safeParse({ sections: [{ steps: [{ ...step, images: [{ name }] }] }] }).success).toBe(false);
  });

  it.each(["s01-start.png", "a.jpg", "b.jpeg", "c-2.webp"])("should take the picture name %s", (name) => {
    expect(scenarioDemo.safeParse({ sections: [{ steps: [{ ...step, images: [{ name }] }] }] }).success).toBe(true);
  });
});

describe("scenarioImportBody with a demo", () => {
  const demo = { sections: [{ steps: [{ say: "I open the claim." }] }] };

  it("should keep the demo it is given, and leave it absent when it is left out", () => {
    const parsed = scenarioImportBody.parse({
      groups: [
        {
          title: "Epic",
          scenarios: [
            { title: "With", story: "As a landlord", demo },
            { title: "Without", story: "As a landlord" }
          ]
        }
      ]
    });
    expect(parsed.groups[0]?.scenarios[0]?.demo).toEqual(demo);
    expect(parsed.groups[0]?.scenarios[1]?.demo).toBeUndefined();
  });

  it("should take null as removing the demo", () => {
    const parsed = scenarioImportBody.parse({ groups: [{ title: "Epic", scenarios: [{ title: "With", story: "As a landlord", demo: null }] }] });
    expect(parsed.groups[0]?.scenarios[0]?.demo).toBeNull();
  });

  it("should name where a demo is wrong", () => {
    const result = scenarioImportBody.safeParse({
      groups: [
        {
          title: "Epic",
          scenarios: [{ title: "With", story: "As a landlord", demo: { sections: [{ steps: [{ say: "x", images: [{ name: "Shot.PNG" }] }] }] } }]
        }
      ]
    });
    expect(issueLines(result.error as NonNullable<typeof result.error>)[0]).toMatch(/^groups\.0\.scenarios\.0\.demo\.sections\.0\.steps\.0\.images\.0\.name: /);
  });

  it("should take a demo, or null, as a change on its own", () => {
    expect(updateScenarioBody.parse({ demo })).toEqual({ demo });
    expect(updateScenarioBody.parse({ demo: null })).toEqual({ demo: null });
  });
});
