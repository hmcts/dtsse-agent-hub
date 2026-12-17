"use client";

import { useState } from "react";
import { AssistantMarkdown } from "@/components/assistant/AssistantMarkdown";
import type { DemoImage, DemoStep, ScenarioDemo } from "@/feedback/scenario-demo";
import { demoImageUrl } from "./reviewClient";
import { Icon } from "./shellLook";

/**
 * Said aloud word for word, so it is set large in a serif the presenter can read at a glance while talking; larger
 * still on the script's own page, which has the width for it.
 */
const SAY = { rail: "font-serif text-[19px] leading-relaxed text-asst-text", page: "font-serif text-[22px] leading-relaxed text-asst-text" };

export type ScriptPlace = keyof typeof SAY;

/** The headings of the title, a section and a step: under the rail's landmark, or the page's own from the top. */
const LEVELS = {
  rail: { title: "h2", section: "h3", step: "h4" },
  page: { title: "h1", section: "h2", step: "h3" }
} as const;

/**
 * One picture under a step: the full width of the script, loaded only as it scrolls near, with its caption under it. One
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

function Step({ step, number, imageSrc, place }: Readonly<{ step: DemoStep; number: number; imageSrc: (name: string) => string; place: ScriptPlace }>) {
  const Heading = LEVELS[place].step;
  return (
    <li className="flex gap-3">
      <span
        aria-hidden="true"
        className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-asst-accent text-[13px] font-semibold text-asst-ink tabular-nums"
      >
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <Heading className="sr-only">Step {number}</Heading>
        {step.say === undefined ? null : (
          <div className={SAY[place]}>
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
 * A scenario's demo script: its title, the checks before going live (folded away), the opening, then each section's
 * steps numbered on from the last, each with what to say, what to do, its pictures and what to check. Headings make it
 * navigable by screen reader: the title's, then a section's, then each step's. The one renderer for both places a
 * script is read, its own tab and the rail beside the prototype.
 */
export function DemoScript({
  title,
  demo,
  imageSrc,
  place
}: Readonly<{ title: string; demo: ScenarioDemo; imageSrc: (name: string) => string; place: ScriptPlace }>) {
  // Steps are numbered on through the sections, as the presenter refers to them: "step 7" is one place in the script.
  const firstStep: number[] = [];
  let next = 1;
  for (const section of demo.sections) {
    firstStep.push(next);
    next += section.steps.length;
  }
  const level = LEVELS[place];
  const Title = level.title;
  const Section = level.section;
  return (
    <>
      <div className="flex flex-col gap-0.5">
        <Title id="demo-title" className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-asst-muted">
          <Icon name="present" className="size-3.5" />
          Demo script
        </Title>
        <p className={place === "page" ? "text-2xl font-semibold leading-tight text-asst-text" : "text-[15px] font-semibold leading-snug text-asst-text"}>
          {title}
        </p>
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
          <Section className="text-xs font-semibold uppercase tracking-wide text-asst-accent">Opening</Section>
          <div className={SAY[place]}>
            <span className="sr-only">Say: </span>
            <AssistantMarkdown source={demo.opening} />
          </div>
        </section>
      )}
      {demo.sections.map((section, index) => (
        <section key={`${index}-${section.title ?? ""}`} className="flex flex-col gap-4">
          {section.title === undefined ? null : (
            <Section className="border-t border-asst-line pt-4 text-xs font-semibold uppercase tracking-wide text-asst-accent">{section.title}</Section>
          )}
          <ol start={firstStep[index]} className="flex flex-col gap-6">
            {section.steps.map((step, at) => {
              const number = (firstStep[index] as number) + at;
              return <Step key={number} step={step} number={number} imageSrc={imageSrc} place={place} />;
            })}
          </ol>
        </section>
      ))}
    </>
  );
}

/**
 * The script on its own page, the tab Demo opens: a comfortable reading width, its pictures from the review link's
 * route. A client component because the pictures' addresses are made here, and a picture that will not load is shown
 * as missing.
 */
export function DemoScriptPage({ token, scenarioId, title, demo }: Readonly<{ token: string; scenarioId: string; title: string; demo: ScenarioDemo }>) {
  return (
    <main className="mx-auto flex w-full max-w-[760px] flex-col gap-8 px-6 pb-16 pt-8">
      <DemoScript title={title} demo={demo} imageSrc={(name) => demoImageUrl(token, scenarioId, name)} place="page" />
    </main>
  );
}
