import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { selectSetup, setupCounts, type VerificationSetup, verificationSetup } from "./setup.ts";

const SETUP = {
  vars: { court: "1" },
  sign_ins: [
    {
      name: "verified",
      reference: [{ goto: "/sign-in" }, { fill: "#password", value: "{{secret:pip_password}}" }, { click: "#continue" }],
      target: [{ goto: "/login" }, { fill: "#password", value: "{{secret:cath_password}}" }, { click: "#continue" }]
    }
  ],
  set_up: {
    reference: [
      {
        label: "Seed a list",
        http: { method: "POST", url: "{{target}}/api/publication", json: { court: "{{court}}" } },
        capture: { artefact: { json: "$.id" } }
      }
    ],
    target: [{ label: "Seed a list", http: { method: "POST", url: "{{target}}/api/publication" }, capture: { artefact: { json: "$.id" } } }]
  },
  clean_up: {
    reference: [{ label: "Remove it", http: { method: "DELETE", url: "{{target}}/api/publication/{{artefact}}" } }],
    target: [{ label: "Remove it", http: { method: "DELETE", url: "{{target}}/api/publication/{{artefact}}" } }]
  },
  pages: [
    { id: "home", reference: "/", target: "/" },
    { id: "summary", reference: "/summary-of-publications?locationId={{court}}", target: "/summary-of-publications", tickets: ["743"] },
    { id: "civil", reference: "/list/{{artefact}}", target: "/lists/{{artefact}}", list_type: "CIVIL_DAILY_CAUSE_LIST", view_as: "verified" }
  ],
  journeys: [
    {
      id: "subscription-basket",
      description: "A verified user subscribes to a court",
      view_as: "verified",
      tickets: ["743"],
      reference: [{ goto: "/subscription-management" }, { checkpoint: "subscriptions" }],
      target: [{ goto: "/subscriptions" }, { checkpoint: "subscriptions" }]
    }
  ],
  files: [
    { id: "civil-pdf", kind: "pdf", page: "civil", reference: "/file/{{artefact}}.pdf", target: "/files/{{artefact}}.pdf" },
    { id: "all-excel", kind: "excel", reference: "/file/all.xlsx", target: "/files/all.xlsx" }
  ]
};

function parsed(value: unknown = SETUP): VerificationSetup {
  return verificationSetup.parse(value);
}

function problems(value: unknown): { path: string; message: string }[] {
  const result = verificationSetup.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

describe("verificationSetup", () => {
  it("should accept a set-up whose every name is defined on its side", () => {
    // Act
    const setup = parsed();

    // Assert
    expect(setupCounts(setup)).toEqual({ pages: 3, journeys: 1, files: 2, signIns: 1 });
  });

  it("should accept an empty set-up, which the Assistant then fills in", () => {
    // Act
    const setup = parsed({});

    // Assert
    expect(setupCounts(setup)).toEqual({ pages: 0, journeys: 0, files: 0, signIns: 0 });
  });

  it("should refuse a name only the other side's set-up captures", () => {
    // Arrange
    const value = { ...SETUP, set_up: { reference: SETUP.set_up.reference, target: [] } };

    // Act
    const found = problems(value);

    // Assert
    expect(found).toContainEqual({ path: "pages.2.target", message: "{{artefact}} is not defined" });
    expect(found).toContainEqual({ path: "clean_up.target.0.http.url", message: "{{artefact}} is not defined" });
    expect(found).not.toContainEqual(expect.objectContaining({ path: "pages.2.reference" }));
  });

  it("should refuse a set-up step that uses what a later step captures", () => {
    // Arrange
    const value = {
      set_up: {
        reference: [
          { label: "Use", http: { method: "GET", url: "{{target}}/{{later}}" } },
          { label: "Capture", http: { method: "GET", url: "{{target}}" }, capture: { later: { json: "$.id" } } }
        ],
        target: []
      }
    };

    // Act
    const found = problems(value);

    // Assert
    expect(found).toEqual([{ path: "set_up.reference.0.http.url", message: "{{later}} is not defined" }]);
  });

  it("should refuse a var that uses one declared after it", () => {
    // Act
    const found = problems({ vars: { first: "{{second}}", second: "x" } });

    // Assert
    expect(found).toEqual([{ path: "vars.first", message: "{{second}} is not defined" }]);
  });

  it("should refuse repeated ids and references to a sign-in or page that is not there", () => {
    // Arrange
    const value = {
      pages: [
        { id: "home", reference: "/", target: "/", view_as: "nobody" },
        { id: "home", reference: "/a", target: "/b" }
      ],
      files: [{ id: "f", kind: "pdf", page: "missing", reference: "/f.pdf", target: "/f.pdf" }]
    };

    // Act
    const found = problems(value);

    // Assert
    expect(found).toEqual(
      expect.arrayContaining([
        { path: "pages.0.id", message: "home is used more than once" },
        { path: "pages.1.id", message: "home is used more than once" },
        { path: "pages.0.view_as", message: "there is no sign-in called nobody" },
        { path: "files.0.page", message: "there is no page called missing" }
      ])
    );
  });

  it("should refuse a page path that does not start with /", () => {
    // Act
    const found = problems({ pages: [{ id: "home", reference: "https://elsewhere.test/", target: "/" }] });

    // Assert
    expect(found).toEqual([{ path: "pages.0.reference", message: "must be a path starting with /" }]);
  });

  it("should refuse an id that is not lower-case letters, digits and hyphens", () => {
    // Act
    const found = problems({ pages: [{ id: "Home Page", reference: "/", target: "/" }] });

    // Assert
    expect(found.map((problem) => problem.path)).toEqual(["pages.0.id"]);
  });
});

describe("selectSetup", () => {
  it("should select every page, journey and file when everything is checked", () => {
    // Act
    const selection = selectSetup(parsed(), "all", null);

    // Assert
    expect(selection.pages.map((page) => page.id)).toEqual(["home", "summary", "civil"]);
    expect(selection.journeys.map((journey) => journey.id)).toEqual(["subscription-basket"]);
    expect(selection.files.map((file) => file.id)).toEqual(["civil-pdf", "all-excel"]);
  });

  it("should select a ticket's pages and journeys when one ticket is checked", () => {
    // Act
    const selection = selectSetup(parsed(), "ticket", "743");

    // Assert
    expect(selection.pages.map((page) => page.id)).toEqual(["summary"]);
    expect(selection.journeys.map((journey) => journey.id)).toEqual(["subscription-basket"]);
    expect(selection.files).toEqual([]);
  });

  it("should select a list type's pages and the files they offer when one list type is checked", () => {
    // Act
    const selection = selectSetup(parsed(), "list-type", "CIVIL_DAILY_CAUSE_LIST");

    // Assert
    expect(selection.pages.map((page) => page.id)).toEqual(["civil"]);
    expect(selection.journeys).toEqual([]);
    expect(selection.files.map((file) => file.id)).toEqual(["civil-pdf"]);
  });

  it("should select the page at the target's path when one page is checked", () => {
    // Act
    const selection = selectSetup(parsed(), "route", "/summary-of-publications");

    // Assert
    expect(selection.pages.map((page) => page.id)).toEqual(["summary"]);
  });

  it("should select one journey and no pages when one journey is checked", () => {
    // Act
    const selection = selectSetup(parsed(), "journey", "subscription-basket");

    // Assert
    expect(selection).toEqual({ pages: [], journeys: [expect.objectContaining({ id: "subscription-basket" })], files: [] });
  });
});

describe("the visual-regression-setup skill", () => {
  it("should teach a worked example the set-up accepts", () => {
    // Arrange
    const skill = readFileSync(new URL("../../packages/agent-hub/plugins/visual-regression/skills/visual-regression-setup/SKILL.md", import.meta.url), "utf8");
    const example = [...skill.matchAll(/```json\n([\s\S]*?)```/g)].at(-1)?.[1];

    // Act
    const parsed = verificationSetup.safeParse(JSON.parse(example ?? "null"));

    // Assert
    expect(parsed.error?.issues ?? []).toEqual([]);
  });
});
