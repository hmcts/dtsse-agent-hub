import { describe, expect, it } from "vitest";
import { isRunFile, runBlobPath, runPrefix, runPrefixOf, visualRegressionBlobSettings } from "./blob.ts";

describe("isRunFile", () => {
  it("should take a path under report/, capture/ or fix/", () => {
    expect(isRunFile("report/index.html")).toBe(true);
    expect(isRunFile("capture/pages/home/en/default/screenshot.png")).toBe(true);
    expect(isRunFile("capture/journeys/sign-in@verified/en/01-start/meta.json")).toBe(true);
    expect(isRunFile("fix/targets.json")).toBe(true);
    expect(isRunFile("fix/civil-daily-cause-list.tar.gz")).toBe(true);
  });

  it("should refuse a path anywhere else, or one that steps out of the run's folder", () => {
    expect(isRunFile("index.html")).toBe(false);
    expect(isRunFile("other/index.html")).toBe(false);
    expect(isRunFile("report/../../other-run/report/index.html")).toBe(false);
    expect(isRunFile("report/./index.html")).toBe(false);
    expect(isRunFile("report//index.html")).toBe(false);
    expect(isRunFile("/report/index.html")).toBe(false);
    expect(isRunFile("report/")).toBe(false);
  });
});

describe("runBlobPath and runPrefixOf", () => {
  it("should keep a run's files under its verification's folder, and find the run's folder from any of them", () => {
    // Act
    const blob = runBlobPath("v1", "r1", "report/index.html");

    // Assert
    expect(blob).toBe("verifications/v1/runs/r1/report/index.html");
    expect(runPrefixOf(blob)).toBe(runPrefix("v1", "r1"));
  });

  it("should refuse a path the runner may not write", () => {
    expect(() => runBlobPath("v1", "r1", "../r2/report/index.html")).toThrow(/is not a path under report\/, capture\/ or fix\//);
  });

  it("should refuse a blob that is in no run's folder", () => {
    expect(() => runPrefixOf("feedback/p1/snapshots/t1.json.gz")).toThrow(/is not in a run's folder/);
  });
});

describe("visualRegressionBlobSettings", () => {
  const ACCOUNT = { FEEDBACK_STORAGE_ACCOUNT_URL: "https://dtsseagenthubaat.blob.core.windows.net" };

  it("should use the hub's storage account with a container of its own", () => {
    expect(visualRegressionBlobSettings(ACCOUNT)).toEqual({
      kind: "identity",
      accountUrl: "https://dtsseagenthubaat.blob.core.windows.net",
      container: "visual-regression"
    });
  });

  it("should take the container from the environment when it is one Azure accepts", () => {
    expect(visualRegressionBlobSettings({ ...ACCOUNT, VISUAL_REGRESSION_STORAGE_CONTAINER: "vr-runs" })?.container).toBe("vr-runs");
    expect(visualRegressionBlobSettings({ ...ACCOUNT, VISUAL_REGRESSION_STORAGE_CONTAINER: "VR_Runs" })).toBeUndefined();
  });

  it("should have no settings without a storage account", () => {
    expect(visualRegressionBlobSettings({})).toBeUndefined();
  });
});
