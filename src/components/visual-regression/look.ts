/** What the visual regression pages share and the server page reads too: where each page is, and which tabs a verification has. */

export const VISUAL_REGRESSION_PATH = "/assistant/visual-regression";
export const NEW_VERIFICATION_PATH = `${VISUAL_REGRESSION_PATH}/new`;

export const TOOL_TITLE = "Visual regression tool";
export const TOOL_SUBTITLE = "Start a new visual regression verification or find an existing one";

export function verificationPath(verificationId: string): string {
  return `${VISUAL_REGRESSION_PATH}/${verificationId}`;
}

export const TABS = ["overview", "runs", "people", "settings"] as const;
export type VerificationTab = (typeof TABS)[number];

export const TAB_LABELS: Readonly<Record<VerificationTab, string>> = {
  overview: "Overview",
  runs: "Runs",
  people: "People",
  settings: "Settings"
};

/** The tab `?tab=` names, if the viewer may see it, or the overview: settings are the owner's alone. */
export function verificationTab(value: unknown, owner: boolean): VerificationTab {
  const tab = TABS.find((t) => t === value) ?? "overview";
  return tab === "settings" && !owner ? "overview" : tab;
}
