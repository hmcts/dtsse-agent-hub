import { describe, expect, it } from "vitest";
import { CLIENT_FEATURES } from "./features.ts";

// Invariants first, and then — deliberately, for the reason given below — a second copy of the list. Adding a
// feature is an entry in `CLIENT_FEATURES`, the code that reads the field, and a name here.
describe("CLIENT_FEATURES", () => {
  it("should name each feature once in the form the hub accepts", () => {
    expect(new Set(CLIENT_FEATURES).size).toBe(CLIENT_FEATURES.length);
    for (const feature of CLIENT_FEATURES) {
      expect(feature, feature).toMatch(/^[a-z0-9][a-z0-9:_-]*$/);
      expect(feature.length, feature).toBeLessThanOrEqual(50);
    }
  });

  // **The count, which is what catches a name going missing whichever one it is.** This list and the hub's
  // `ClientFeature` union are each a single line, and every change that adds a feature edits those same two lines,
  // so two branches doing it conflict and a resolution that takes either side drops the other's name. Nothing else
  // would catch that: a shorter array of the same type still typechecks. A count also fails a name *added* without
  // an assertion below, which the per-name list cannot, and which is how this file came to claim a standard it did
  // not meet.
  it("should hold every feature this build claims, so a name dropped in a merge fails here", () => {
    expect(CLIENT_FEATURES).toHaveLength(19);
  });

  /**
   * **Every name, spelled out, and the duplication is the point.** The count above says a name went; this says which,
   * so whoever reads the failure is not left to work it out. Adding a feature means a line here as well as the entry
   * and the code that reads the field — the one place in this file that is deliberately not an invariant.
   *
   * What each loss costs, because they are not alike. `memory-anon` and `lookups` are *misdiagnosed* to the person
   * rather than merely withheld: without the first, the hub refuses a report with no `anon_bytes` and the Size
   * section says their assistant is an older version that cannot report its memory; without the second, the hub
   * answers a lookup with `unsupported` and the search says their assistant needs an update it will get on its next
   * restart — which it will not, the claim being missing from the published client. `stop`, `attachments` and
   * `files` are quieter: the feature is withheld and nothing says so, which is why these two are worth the words and
   * those three are covered by being on the list at all. `model-alias` is quiet the same way, except that
   * what is withheld is a reassurance: the Assistant section's model choice tells the person their choice waits for the next start,
   * which is wrong for a pod running this build.
   * `github-lookups` is misdiagnosed as `lookups` is, for the GitHub repository and Project searches alone.
   * `jira-epic-paging` is quiet: an epic import reads its first page alone and says the epic has more stories than can be imported at once.
   * `jira-lookups` is misdiagnosed as `lookups` is, for the reads of one Jira epic or issue the Scenarios page makes.
   * `deck-build` is misdiagnosed the same way: the slides panel says the assistant needs an update to build an older
   * version's .pptx.
   * `docmosis-library` is too: the template library says the assistant needs an update, and never lists a template.
   * `slides-always-on` is worse: the slides panel tells a person with nothing ticked to restart their assistant to
   * build a version, and a restart does not change the answer.
   * `plain-prompt` is the same: every chat on this build tells its person to restart their assistant, for ever.
   * `items` is refused in words: the document panel says the assistant needs an update to hold a second document or a
   * ticket, which a restart onto this build would not change.
   * `morning-briefing` is withheld with nothing said: the sidebar's plus never offers Morning briefing on this build.
   */
  it.each([
    "attachments",
    "deck-build",
    "docmosis-library",
    "files",
    "github-lookups",
    "item-templates",
    "items",
    "jira-epic-paging",
    "jira-lookups",
    "lookups",
    "memory-anon",
    "model-alias",
    "morning-briefing",
    "plain-prompt",
    "slides-always-on",
    "stop",
    "welsh",
    "welsh-review",
    "welsh-setup"
  ])("should claim %s", (feature) => {
    expect(CLIENT_FEATURES).toContain(feature);
  });
});
