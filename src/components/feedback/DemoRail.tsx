"use client";

import type { ScenarioDemo } from "@/feedback/scenario-demo";
import { DemoScript } from "./DemoScript";
import { button, DEMO_RAIL } from "./shellLook";

export type RailView = "script" | "comments";

/**
 * Which of the two the right-hand rail shows while a demo is open: the script, or the page's comments. Two pressed
 * buttons rather than tabs, because each rail is its own landmark and the comments one is there without a demo too.
 */
export function RailSwitch({ view, onView }: Readonly<{ view: RailView; onView: (view: RailView) => void }>) {
  const option = (value: RailView, label: string) => (
    <button
      type="button"
      aria-pressed={view === value}
      onClick={() => onView(value)}
      className={`${button("quiet", "sm")} aria-pressed:bg-asst-active aria-pressed:text-asst-text`}
    >
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Right-hand panel" className="flex shrink-0 items-center gap-0.5 rounded-lg border border-asst-line bg-asst-field p-0.5">
      {option("script", "Script")}
      {option("comments", "Comments")}
    </div>
  );
}

/**
 * The script beside the prototype, for a presenter whose browser would not open it in a tab of its own: the rail's
 * header to switch to the comments or close the demo, over the script.
 */
export function DemoRail({
  title,
  demo,
  imageSrc,
  onView,
  onClose
}: Readonly<{
  title: string;
  demo: ScenarioDemo;
  imageSrc: (name: string) => string;
  onView: (view: RailView) => void;
  onClose: () => void;
}>) {
  return (
    <aside id="review-demo" aria-labelledby="demo-title" className={`${DEMO_RAIL} flex flex-col border-l border-asst-line bg-asst-panel`}>
      <div className="flex items-center gap-2 border-b border-asst-line px-4 py-2.5">
        <RailSwitch view="script" onView={onView} />
        <button type="button" onClick={onClose} className={`${button("quiet", "sm")} ml-auto`}>
          Close demo
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pb-10 pt-4">
        <DemoScript title={title} demo={demo} imageSrc={imageSrc} place="rail" />
      </div>
    </aside>
  );
}
