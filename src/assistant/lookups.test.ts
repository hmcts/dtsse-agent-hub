import { describe, expect, it } from "vitest";
import {
  breadcrumb,
  checkResults,
  isGithubKind,
  isJiraDetailKind,
  lookupAnswerBody,
  lookupQuery,
  lookupResponse,
  lookupResults,
  MAX_LOOKUP_RESULTS,
  SPACE_KEY_RE,
  searchable
} from "./lookups.ts";

const PAGE = {
  id: "280959611",
  title: "Technical spec",
  space_id: "280952876",
  space_key: "PEG",
  space_name: "Platform Engineering",
  ancestors: ["Platform Engineering", "Products"]
};

describe("lookupQuery and searchable", () => {
  it("should trim, squash spaces and cut the query when it is stored", () => {
    expect(lookupQuery("  case   flags \n")).toBe("case flags");
    expect(lookupQuery("x".repeat(150))).toHaveLength(100);
    expect(lookupQuery(42)).toBe("");
  });

  it.each([
    ["a", false],
    ["--", false],
    ["ab", true],
    ["é1", true]
  ])("should answer %j as %s when deciding whether it is worth a search", (query, expected) => {
    expect(searchable(query)).toBe(expected);
  });
});

describe("lookupAnswerBody and checkResults", () => {
  it("should accept results or a known error when the pod answers", () => {
    expect(lookupAnswerBody.safeParse({ results: [PAGE] }).success).toBe(true);
    expect(lookupAnswerBody.safeParse({ error: "signed_out" }).success).toBe(true);
    expect(lookupAnswerBody.safeParse({ error: "failed", detail: "Confluence said no" }).success).toBe(true);
  });

  it.each([
    [{ results: Array.from({ length: MAX_LOOKUP_RESULTS + 1 }, () => PAGE) }],
    [{ error: "nope" }],
    [{ results: [], error: "failed" }],
    [{ error: "failed", detail: "x".repeat(301) }]
  ])("should refuse %j when it breaks the contract", (body) => {
    expect(lookupAnswerBody.safeParse(body).success).toBe(false);
  });

  it("should refuse results of the wrong kind, or with a field the contract does not name, when checked against the lookup", () => {
    expect(checkResults("confluence_page", [PAGE])).toEqual([PAGE]);
    expect(checkResults("jira_project", [PAGE])).toBeUndefined();
    expect(checkResults("confluence_page", [{ ...PAGE, url: "https://evil.example" }])).toBeUndefined();
    expect(checkResults("confluence_page", [{ ...PAGE, id: "12; DROP" }])).toBeUndefined();
    expect(checkResults("jira_project", [{ key: "VIBE", name: "Vibe-Coding Enablement" }])).toEqual([{ key: "VIBE", name: "Vibe-Coding Enablement" }]);
  });

  it("should accept a page with or without its opening words, and refuse words longer than the limit", () => {
    expect(checkResults("confluence_page", [{ ...PAGE, excerpt: "1. System Architecture" }])).toEqual([{ ...PAGE, excerpt: "1. System Architecture" }]);
    expect(checkResults("confluence_page", [{ ...PAGE, excerpt: "x".repeat(161) }])).toBeUndefined();
    expect(checkResults("confluence_page", [{ ...PAGE, excerpt: " " }])).toBeUndefined();
  });

  it("should accept a page in a personal space when its owner's username is an email address", () => {
    const page = { ...PAGE, space_key: "~Martin.Fox1@justice.gov.uk" };
    expect(checkResults("confluence_page", [page])).toEqual([page]);
  });
});

describe("SPACE_KEY_RE", () => {
  it.each([["PEG"], ["DTS_CCI-2"], ["~saz.ali"], ["~Martin.Fox1@justice.gov.uk"]])("should accept %j as a space key", (key) => {
    expect(SPACE_KEY_RE.test(key)).toBe(true);
  });

  it.each([["PEG.X"], ["a@b"], ["~patrick.o'sullivan"], ['CCD" OR space = "HR'], ["~"], ["~a\\b"]])(
    "should refuse %j, since a key goes inside the CQL's quotes",
    (key) => {
      expect(SPACE_KEY_RE.test(key)).toBe(false);
    }
  );
});

describe("lookupResults", () => {
  it("should build each link from the ids on the HMCTS site when results are shown", () => {
    expect(lookupResults("confluence_page", [PAGE])).toEqual([{ ...PAGE, url: "https://hmcts.atlassian.net/wiki/spaces/PEG/pages/280959611" }]);
    expect(lookupResults("jira_project", [{ key: "VIBE", name: "Vibe" }])).toEqual([
      { key: "VIBE", name: "Vibe", url: "https://hmcts.atlassian.net/browse/VIBE" }
    ]);
  });

  it("should show nothing when what is stored is not what the kind answers", () => {
    expect(lookupResults("jira_project", [PAGE])).toEqual([]);
    expect(lookupResults("jira_project", null)).toEqual([]);
  });
});

describe("lookupResponse", () => {
  const row = { kind: "confluence_page", status: "pending", results: null, error: null, detail: null };

  it("should be nothing yet while the pod has not answered", () => {
    expect(lookupResponse(row)).toBeUndefined();
  });

  it.each([
    [
      { status: "done", results: [PAGE] },
      { status: "done", results: lookupResults("confluence_page", [PAGE]) }
    ],
    [{ status: "failed", error: "signed_out" }, { status: "signed_out" }],
    // A GitHub one carries why, since its way back is signing in again to an account that is already connected.
    [
      { status: "failed", error: "signed_out", detail: "Sign in to GitHub again" },
      { status: "signed_out", detail: "Sign in to GitHub again" }
    ],
    [
      { status: "failed", error: "superseded" },
      { status: "done", results: [] }
    ],
    [
      { status: "failed", error: "failed", detail: "Confluence is down" },
      { status: "failed", detail: "Confluence is down" }
    ],
    [
      { status: "failed", error: "failed" },
      { status: "failed", detail: "The search did not work. Try again." }
    ]
  ])("should answer %j as %j when the pod has answered", (change, expected) => {
    expect(lookupResponse({ ...row, ...change })).toEqual(expected);
  });
});

describe("breadcrumb", () => {
  it("should say the space once when its top page is named after it", () => {
    expect(breadcrumb({ ...PAGE, title: "Spec" })).toEqual(["Platform Engineering", "Products", "Spec"]);
    expect(breadcrumb({ space_name: "CCD", ancestors: ["Home", "Guides"], title: "Flags" })).toEqual(["CCD", "Home", "Guides", "Flags"]);
  });
});

describe("GitHub lookups", () => {
  const REPO = { full_name: "hmcts/cft-workspace", description: null };
  const PROJECT = { owner: "hmcts", number: 12, title: "CFT roadmap" };

  it("should accept repositories and Projects only as their own kind", () => {
    expect(checkResults("github_repo", [REPO])).toEqual([REPO]);
    expect(checkResults("github_project", [PROJECT])).toEqual([PROJECT]);
    expect(checkResults("github_repo", [PROJECT])).toBeUndefined();
    expect(checkResults("github_project", [REPO])).toBeUndefined();
  });

  it.each([
    ["a repository that is not owner/name", "github_repo", { full_name: "cft-workspace", description: null }],
    ["a repository with no description field", "github_repo", { full_name: "hmcts/x" }],
    ["a Project of an owner that is not a login", "github_project", { ...PROJECT, owner: "hmcts --jq ." }],
    ["a Project numbered 0", "github_project", { ...PROJECT, number: 0 }]
  ] as const)("should refuse %s", (_label, kind, result) => {
    expect(checkResults(kind, [result])).toBeUndefined();
  });

  it("should link a repository the browser is shown, and not a Project, whose address the hub cannot know", () => {
    expect(lookupResults("github_repo", [REPO])).toEqual([{ ...REPO, url: "https://github.com/hmcts/cft-workspace" }]);
    expect(lookupResults("github_project", [PROJECT])).toEqual([PROJECT]);
  });

  it("should know a GitHub kind from an Atlassian one", () => {
    expect(isGithubKind("github_repo")).toBe(true);
    expect(isGithubKind("github_project")).toBe(true);
    expect(isGithubKind("jira_project")).toBe(false);
  });
});

describe("searchable for a GitHub Project", () => {
  it("should search for a Project number of any length, and not for one digit of anything else", () => {
    expect(searchable("7", "github_project")).toBe(true);
    expect(searchable("#43", "github_project")).toBe(true);
    expect(searchable("7", "github_repo")).toBe(false);
    expect(searchable("7")).toBe(false);
  });
});

const STORY = {
  key: "HDPI-2",
  summary: "Start a claim",
  description: "As a landlord",
  acceptance_criteria: [{ title: "AC01: it starts", gherkin: "Given a landlord" }],
  status: "In Progress"
};
const EPIC = { key: "HDPI-1", summary: "Claims", stories: [STORY] };
const ISSUE = { ...STORY, type: "Story", parent_key: "HDPI-1" };

describe("the Jira epic and issue lookups", () => {
  it("should tell the kinds that read one issue by key from the searches", () => {
    expect(isJiraDetailKind("jira_epic")).toBe(true);
    expect(isJiraDetailKind("jira_issue")).toBe(true);
    expect(isJiraDetailKind("jira_project")).toBe(false);
  });

  it("should accept an epic with its stories and an issue with its parent, and nothing the contract does not name", () => {
    expect(checkResults("jira_epic", [EPIC])).toEqual([EPIC]);
    expect(checkResults("jira_epic", [{ ...EPIC, truncated: true }])).toEqual([{ ...EPIC, truncated: true }]);
    expect(checkResults("jira_issue", [ISSUE])).toEqual([ISSUE]);
    expect(checkResults("jira_issue", [{ ...ISSUE, parent_key: null, status: null }])).toHaveLength(1);
    expect(checkResults("jira_epic", [{ ...EPIC, url: "https://evil.example" }])).toBeUndefined();
    expect(checkResults("jira_epic", [ISSUE])).toBeUndefined();
    expect(checkResults("jira_issue", [{ ...ISSUE, key: "hdpi-2" }])).toBeUndefined();
  });

  it("should accept a resume token for the next page and refuse it when it is empty or over-long", () => {
    expect(checkResults("jira_epic", [{ ...EPIC, next: "3:Q3Vyc29y" }])).toEqual([{ ...EPIC, next: "3:Q3Vyc29y" }]);
    expect(checkResults("jira_epic", [{ ...EPIC, next: "" }])).toBeUndefined();
    expect(checkResults("jira_epic", [{ ...EPIC, next: "x".repeat(2001) }])).toBeUndefined();
    expect(checkResults("jira_epic", [{ ...EPIC, next: 3 }])).toBeUndefined();
    expect(lookupResults("jira_epic", [{ ...EPIC, next: "3:Q3Vyc29y" }])).toEqual([
      { ...EPIC, next: "3:Q3Vyc29y", url: "https://hmcts.atlassian.net/browse/HDPI-1" }
    ]);
  });

  it("should refuse an epic with more stories than are kept, or a description past the limit", () => {
    expect(checkResults("jira_epic", [{ ...EPIC, stories: Array.from({ length: 201 }, () => STORY) }])).toBeUndefined();
    expect(checkResults("jira_epic", [{ ...EPIC, stories: [{ ...STORY, description: "x".repeat(4001) }] }])).toBeUndefined();
  });

  it("should build the epic's and the issue's link from the key when results are shown", () => {
    expect(lookupResults("jira_epic", [EPIC])).toEqual([{ ...EPIC, url: "https://hmcts.atlassian.net/browse/HDPI-1" }]);
    expect(lookupResults("jira_issue", [ISSUE])).toEqual([{ ...ISSUE, url: "https://hmcts.atlassian.net/browse/HDPI-2" }]);
    expect(lookupResults("jira_epic", [ISSUE])).toEqual([]);
  });
});
