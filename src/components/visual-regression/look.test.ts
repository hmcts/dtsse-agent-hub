import { describe, expect, it } from "vitest";
import { verificationPath, verificationTab } from "./look.ts";

describe("verificationTab", () => {
  it("should open the tab asked for", () => {
    expect(verificationTab("runs", false)).toBe("runs");
    expect(verificationTab("settings", true)).toBe("settings");
  });

  it("should open the overview when the settings are asked for by someone other than the owner", () => {
    expect(verificationTab("settings", false)).toBe("overview");
  });

  it("should open the overview for a tab it does not have", () => {
    expect(verificationTab("comments", true)).toBe("overview");
    expect(verificationTab(undefined, true)).toBe("overview");
  });
});

describe("verificationPath", () => {
  it("should put a verification under the tool's own address", () => {
    expect(verificationPath("v1")).toBe("/assistant/visual-regression/v1");
  });
});
