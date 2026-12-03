/** What the visual regression pages share and the server page reads too: where each page is, and which tabs a verification has. */

export const VISUAL_REGRESSION_PATH = "/assistant/visual-regression";
export const NEW_VERIFICATION_PATH = `${VISUAL_REGRESSION_PATH}/new`;

export const TOOL_TITLE = "Visual regression tool";
export const TOOL_SUBTITLE = "Start a new visual regression verification or find an existing one";

export function verificationPath(verificationId: string): string {
  return `${VISUAL_REGRESSION_PATH}/${verificationId}`;
}

/** A run's own page, with its progress, log and summary. */
export function runPath(verificationId: string, runId: string): string {
  return `${verificationPath(verificationId)}/runs/${runId}`;
}

/** Where a run's report opens: the hub hands the team a ticket to it on the viewer's host. */
export function reportPath(runId: string): string {
  return `${VISUAL_REGRESSION_PATH}/report/${runId}`;
}

export const TABS = ["overview", "setup", "runs", "people", "settings"] as const;
export type VerificationTab = (typeof TABS)[number];

export const TAB_LABELS: Readonly<Record<VerificationTab, string>> = {
  overview: "Overview",
  setup: "Set-up",
  runs: "Runs",
  people: "People",
  settings: "Settings"
};

/** The tab `?tab=` names, if the viewer may see it, or the overview: settings are the owner's alone. */
export function verificationTab(value: unknown, owner: boolean): VerificationTab {
  const tab = TABS.find((t) => t === value) ?? "overview";
  return tab === "settings" && !owner ? "overview" : tab;
}

/**
 * The badge colour a run's status shows in: green passed, amber for differences found, which are for the team to judge,
 * red for every way a run can go wrong, blue while it is going.
 */
export function runBadge(status: string): "passed" | "differs" | "failed" | "open" | "neutral" {
  if (status === "passed" || status === "differs") {
    return status;
  }
  if (status === "failed" || status === "timed-out" || status === "interrupted") {
    return "failed";
  }
  return status === "queued" || status === "running" ? "open" : "neutral";
}

/** What the set-up editor starts with before the owner has saved one: a page pair on each service's home page. */
export const STARTER_SETUP = {
  pages: [{ id: "home", description: "The start page", reference: "/", target: "/" }]
};
