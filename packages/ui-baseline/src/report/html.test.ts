import { describe, expect, it } from "vitest";
import type { PairResult } from "../compare/compare.ts";
import { accessibilityBlock, categoryTag, changedLineCount, diffBlock, esc, findingList, findingsBlock, lineDiff, verdictTag } from "./html.ts";

const pair = (findings: PairResult["findings"], verdict: PairResult["verdict"] = "differs"): PairResult => ({
  id: "home",
  locale: "en",
  state: "default",
  verdict,
  findings
});

describe("esc", () => {
  it("should escape what a captured page could use to inject markup", () => {
    // Act
    const escaped = esc(`<script>alert("x")</script> & more`);

    // Assert
    expect(escaped).toBe("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more");
  });

  it("should give nothing for a missing value", () => {
    expect(esc(undefined)).toBe("");
    expect(esc(null)).toBe("");
  });
});

describe("lineDiff", () => {
  it("should give no lines when the two are the same", () => {
    // Act
    const lines = lineDiff("a\nb", "a\nb");

    // Assert
    expect(lines).toEqual([]);
  });

  it("should mark the reference's lines with - and the target's with +, skipping a long run of the same", () => {
    // Arrange
    const same = ["1", "2", "3", "4", "5", "6"];

    // Act
    const lines = lineDiff(["old", ...same, "end"].join("\n"), ["new", ...same, "END"].join("\n"));

    // Assert
    expect(lines).toEqual(["-old", "+new", " 1", " 2", "@@", " 5", " 6", "-end", "+END"]);
    expect(changedLineCount(lines ?? [])).toBe(4);
  });

  it("should give null when the two are too different to diff", () => {
    // Arrange
    const many = (prefix: string) => Array.from({ length: 1500 }, (_, i) => `${prefix}${i}`).join("\n");

    // Act
    const lines = lineDiff(many("a"), many("b"));

    // Assert
    expect(lines).toBeNull();
  });
});

describe("diffBlock", () => {
  it("should mark each kind of line and escape it", () => {
    // Act
    const html = diffBlock(["@@", "-<b>", "+<i>", " same"]);

    // Assert
    expect(html).toContain('<span class="hunk">@@</span>');
    expect(html).toContain('<span class="del">-&lt;b&gt;</span>');
    expect(html).toContain('<span class="add">+&lt;i&gt;</span>');
    expect(html).toContain('<span class=""> same</span>');
  });
});

describe("verdictTag", () => {
  it("should say a page was not compared when it has no result, or one side did not capture it", () => {
    expect(verdictTag(null)).toContain("not compared");
    expect(verdictTag(pair([], "not-captured"))).toContain("not compared");
  });

  it("should say a page matches when its only findings do not decide", () => {
    expect(verdictTag(pair([{ category: "frame", change: "extra", detail: "banner" }], "match"))).toContain("match");
  });

  it("should count the findings, in red past ten", () => {
    // Arrange
    const finding = { category: "heading", change: "missing", detail: "h2" };

    // Act
    const few = verdictTag(pair([finding]));
    const many = verdictTag(pair(Array.from({ length: 11 }, () => finding)));

    // Assert
    expect(few).toContain("govuk-tag--orange");
    expect(few).toContain("1 finding");
    expect(many).toContain("govuk-tag--red");
    expect(many).toContain("11 findings");
  });
});

describe("findingsBlock", () => {
  it("should say nothing without a result", () => {
    expect(findingsBlock(undefined)).toBe("");
  });

  it("should say a page one side did not capture was not compared", () => {
    expect(findingsBlock(pair([], "not-captured"))).toContain("Not compared");
  });

  it("should say a page matches, with what it inherits and the frame noted", () => {
    // Act
    const html = findingsBlock(
      pair(
        [
          { category: "axe-inherited", change: "serious", detail: "color-contrast: Contrast" },
          { category: "axe-not-compared", change: "target", detail: "axe did not run" },
          { category: "frame", change: "extra", detail: "Beta banner" }
        ],
        "match"
      )
    );

    // Assert
    expect(html).toContain("Matches the reference after normalisation · 1 accessibility issue inherited");
    expect(html).toContain("axe did not run in the target");
    expect(html).toContain("Beta banner");
  });

  it("should group a differing page's findings by category, and list the target's own accessibility issues", () => {
    // Arrange
    const result = {
      ...pair([
        { category: "heading", change: "missing", detail: '"Welcome" (h2)' },
        { category: "heading", change: "extra", detail: '"Hello" (h2)' },
        { category: "custom", change: "odd-one", detail: "<x>" },
        { category: "axe-inherited", change: "serious", detail: "color-contrast: Contrast" },
        { category: "axe-not-compared", change: "source", detail: "axe did not run" }
      ]),
      accessibility: [{ category: "accessibility" as const, change: "link-name", detail: "a link has no name", wcag: "2.4.4" }]
    };

    // Act
    const html = findingsBlock(result);

    // Assert
    expect(html).toContain("3 findings after normalisation");
    expect(html).toContain("Headings");
    expect(html).toContain("odd one");
    expect(html).toContain("&lt;x&gt;");
    expect(html).toContain("color-contrast");
    expect(html).toContain("axe did not run in the reference");
    expect(html).toContain("1 accessibility issue in the target");
  });
});

describe("accessibilityBlock", () => {
  it("should say nothing when the target was not checked, and say so when it was and nothing was found", () => {
    expect(accessibilityBlock(undefined)).toBe("");
    expect(accessibilityBlock([])).toContain("No accessibility issues");
  });
});

describe("categoryTag and findingList", () => {
  it("should number the findings as they are marked, and say which could not be found on the page", () => {
    // Arrange
    const result: PairResult = {
      id: "a",
      locale: "en",
      state: "default",
      verdict: "differs",
      findings: [
        { category: "heading", change: "missing", detail: "Welcome", regions: { source: [{ x: 1, y: 2, width: 3, height: 4 }], target: [] } },
        { category: "text", change: "extra", detail: "split text", regions: { source: [], target: [] } },
        { category: "frame", change: "missing", detail: "Cymraeg", regions: { source: [{ x: 1, y: 2, width: 3, height: 4 }], target: [] } },
        { category: "page", change: "title", detail: "A → B" }
      ]
    };

    // Act
    const html = findingsBlock(result, { ids: "cy" });

    // Assert
    expect(html).toContain("Numbered marks match the findings below");
    expect(html).toContain('id="finding-cy-1" href="#mark-cy-1"');
    expect(html).toContain('class="parity-mark-number parity-mark-number--frame" id="finding-cy-2"');
    expect(html.match(/not located on the page/g)).toHaveLength(1);
    expect(findingsBlock(result)).not.toContain("parity-mark-number");
  });

  it("should name a known category and show an unknown one as it is", () => {
    expect(categoryTag("table")).toContain("Tables");
    expect(categoryTag("other")).toContain("other");
  });

  it("should list findings, or nothing when there are none", () => {
    expect(findingList([])).toBe("");
    expect(findingList([{ category: "pdf", change: "text-differs", detail: "line 3" }])).toContain("text differs");
  });
});
