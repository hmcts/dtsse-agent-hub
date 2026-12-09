"use client";

import { useState } from "react";
import { AssistantMarkdown } from "@/components/assistant/AssistantMarkdown";
import type { DemoImage, DemoStep, ScenarioDemo } from "@/feedback/scenario-demo";
import { button, DEMO_RAIL, Icon } from "./shellLook";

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

/** Said aloud word for word, so it is set large in a serif the presenter can read at a glance while talking. */
const SAY = "font-serif text-[19px] leading-relaxed text-asst-text";

/**
 * One picture under a step: the full width of the rail, loaded only as it scrolls near, with its caption under it. One
 * the demo names that was never uploaded shows its caption and that it is missing, rather than a broken image.
 */
function Picture({ image, src, step }: Readonly<{ image: DemoImage; src: string; step: number }>) {
  const [missing, setMissing] = useState(false);
  return (
    <figure className="flex flex-col gap-1">
      {missing ? (
        <div className="flex items-center gap-2 rounded-lg border border-dashed border-asst-strong px-3 py-4 text-[13px] text-asst-muted">
          <Icon name="image" className="size-4" />
          <span>
            Picture missing: <span className="font-plex-mono">{image.name}</span>
          </span>
        </div>
      ) : (
        // biome-ignore lint/performance/noImgElement: a picture from the hub's own route, which redirects to storage; nothing for next/image to optimise
        <img
          src={src}
          alt={image.caption === undefined ? `Screenshot for step ${step}` : ""}
          loading="lazy"
          decoding="async"
          onError={() => setMissing(true)}
          className="block h-auto w-full rounded-lg border border-asst-line bg-white"
        />
      )}
      {image.caption === undefined ? null : <figcaption className="text-xs leading-snug text-asst-muted">{image.caption}</figcaption>}
    </figure>
  );
}

function Step({ step, number, imageSrc }: Readonly<{ step: DemoStep; number: number; imageSrc: (name: string) => string }>) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden="true"
        className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-asst-accent text-[13px] font-semibold text-asst-ink tabular-nums"
      >
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <h4 className="sr-only">Step {number}</h4>
        {step.say === undefined ? null : (
          <div className={SAY}>
            <span className="sr-only">Say: </span>
            <AssistantMarkdown source={step.say} />
          </div>
        )}
        {step.do === undefined ? null : (
          <div className="rounded-lg bg-asst-raised px-3 py-2 text-[13px] leading-relaxed text-asst-body">
            <span className="sr-only">Do: </span>
            <AssistantMarkdown source={step.do} />
          </div>
        )}
        {(step.images ?? []).map((image) => (
          <Picture key={image.name} image={image} src={imageSrc(image.name)} step={number} />
        ))}
        {step.check === undefined ? null : (
          <p className="flex items-start gap-1.5 text-[13px] leading-snug text-asst-muted">
            <Icon name="check" className="mt-0.5 size-3.5" />
            <span>{step.check}</span>
          </p>
        )}
      </div>
    </li>
  );
}

/**
 * The right-hand rail while a scenario is being presented: the checks before going live (folded away), the opening,
 * then each section's steps numbered on from the last, each with what to say, what to do, its pictures and what to
 * check. Headings make the script navigable by screen reader: the rail's own, then a section's, then each step's.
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
  // Steps are numbered on through the sections, as the presenter refers to them: "step 7" is one place in the script.
  const firstStep: number[] = [];
  let next = 1;
  for (const section of demo.sections) {
    firstStep.push(next);
    next += section.steps.length;
  }
  return (
    <aside id="review-demo" aria-labelledby="demo-title" className={`${DEMO_RAIL} flex flex-col border-l border-asst-line bg-asst-panel`}>
      <div className="flex items-center gap-2 border-b border-asst-line px-4 py-2.5">
        <RailSwitch view="script" onView={onView} />
        <button type="button" onClick={onClose} className={`${button("quiet", "sm")} ml-auto`}>
          Close demo
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pb-10 pt-4">
        <div className="flex flex-col gap-0.5">
          <h2 id="demo-title" className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-asst-muted">
            <Icon name="present" className="size-3.5" />
            Demo script
          </h2>
          <p className="text-[15px] font-semibold leading-snug text-asst-text">{title}</p>
        </div>
        {demo.goLive === undefined ? null : (
          <details className="group rounded-lg border border-asst-warn/40 bg-asst-warn/10 text-[13px] text-asst-text">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-asst-accent [&::-webkit-details-marker]:hidden">
              <Icon name="chevron" className="size-3.5 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
              Before you go live
            </summary>
            <ul className="flex list-disc flex-col gap-1.5 pb-3 pl-9 pr-3 leading-snug">
              {demo.goLive.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ul>
          </details>
        )}
        {demo.opening === undefined ? null : (
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-asst-accent">Opening</h3>
            <div className={SAY}>
              <span className="sr-only">Say: </span>
              <AssistantMarkdown source={demo.opening} />
            </div>
          </section>
        )}
        {demo.sections.map((section, index) => (
          <section key={`${index}-${section.title ?? ""}`} className="flex flex-col gap-4">
            {section.title === undefined ? null : (
              <h3 className="border-t border-asst-line pt-4 text-xs font-semibold uppercase tracking-wide text-asst-accent">{section.title}</h3>
            )}
            <ol start={firstStep[index]} className="flex flex-col gap-6">
              {section.steps.map((step, at) => {
                const number = (firstStep[index] as number) + at;
                return <Step key={number} step={step} number={number} imageSrc={imageSrc} />;
              })}
            </ol>
          </section>
        ))}
      </div>
    </aside>
  );
}
