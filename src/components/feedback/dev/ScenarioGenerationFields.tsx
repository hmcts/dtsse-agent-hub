"use client";

import { useId, useState } from "react";
import { MAX_SOURCE_NAME, MAX_SOURCES, MAX_STORIES, parseJiraKeys } from "@/feedback/scenario-generation";
import { FIELD } from "./look";

/**
 * What the team gives the Assistant to write scenarios from: Jira epic keys, and stories pasted or read from .feature
 * and Markdown files. The wizard and the Scenarios page share these fields, so the checks are one set.
 */

export interface GenerationDraft {
  epics: string;
  stories: string;
  /** The files the stories were read from, named to the Assistant. */
  sources: string[];
}

export const EMPTY_DRAFT: GenerationDraft = { epics: "", stories: "", sources: [] };

export function draftIsEmpty(draft: GenerationDraft): boolean {
  return draft.epics.trim() === "" && draft.stories.trim() === "";
}

/** What is wrong with the draft, in a sentence, or null when it can be sent. */
export function draftError(draft: GenerationDraft): string | null {
  const { keys, invalid } = parseJiraKeys(draft.epics);
  if (invalid.length > 0) {
    return `${invalid.join(", ")} ${invalid.length === 1 ? "is not a Jira key" : "are not Jira keys"}; use keys such as HDPI-123`;
  }
  if (keys.length === 0 && draft.stories.trim() === "") {
    return "Give at least one Jira epic key or some stories";
  }
  if (draft.stories.length > MAX_STORIES) {
    return `Keep the stories to ${MAX_STORIES.toLocaleString("en-GB")} characters; generate from part of them at a time`;
  }
  return null;
}

/** The action's input for a draft that passed `draftError`. */
export function draftInput(draft: GenerationDraft, linkLabel?: string) {
  return {
    jiraKeys: parseJiraKeys(draft.epics).keys,
    stories: draft.stories,
    sources: draft.sources,
    ...(linkLabel === undefined || linkLabel === "" ? {} : { linkLabel })
  };
}

export interface StoryFiles {
  read: { name: string; text: string }[];
  /** The names of the files that could not be read. */
  skipped: string[];
}

/** Reads each file's text, setting aside by name any that cannot be read. */
export async function readStoryFiles(files: readonly File[]): Promise<StoryFiles> {
  const result: StoryFiles = { read: [], skipped: [] };
  for (const file of files) {
    try {
      result.read.push({ name: file.name, text: await file.text() });
    } catch {
      result.skipped.push(file.name);
    }
  }
  return result;
}

/** The draft with the files' text added to its stories and their names to its sources. */
export function withStoryFiles(current: GenerationDraft, read: StoryFiles["read"]): GenerationDraft {
  let stories = current.stories;
  const sources = [...current.sources];
  for (const file of read) {
    stories = `${stories}${stories === "" || stories.endsWith("\n") ? "" : "\n\n"}${file.text}`;
    if (sources.length < MAX_SOURCES) {
      sources.push(file.name.slice(0, MAX_SOURCE_NAME));
    }
  }
  return { ...current, stories, sources };
}

export function ScenarioGenerationFields({
  draft,
  onChange,
  disabled = false
}: Readonly<{ draft: GenerationDraft; onChange: (update: (draft: GenerationDraft) => GenerationDraft) => void; disabled?: boolean }>) {
  const ids = useId();
  const [skipped, setSkipped] = useState<string[]>([]);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1 text-[13px]">
        <label htmlFor={`${ids}-epics`}>Jira epic keys</label>
        <p id={`${ids}-epics-hint`} className="text-xs text-asst-faint">
          Separate them with commas or spaces. The Assistant reads each epic and writes a scenario for every story under it.
        </p>
        <input
          id={`${ids}-epics`}
          value={draft.epics}
          disabled={disabled}
          placeholder="HDPI-100, HDPI-200"
          aria-describedby={`${ids}-epics-hint`}
          onChange={(event) => {
            const epics = event.target.value;
            onChange((current) => ({ ...current, epics }));
          }}
          className={`${FIELD} max-w-md`}
        />
      </div>
      <div className="flex flex-col gap-1 text-[13px]">
        <label htmlFor={`${ids}-stories`}>Stories (.feature or Markdown)</label>
        <textarea
          id={`${ids}-stories`}
          value={draft.stories}
          rows={6}
          disabled={disabled}
          spellCheck={false}
          onChange={(event) => {
            const stories = event.target.value;
            onChange((current) => ({ ...current, stories }));
          }}
          className={`${FIELD} font-mono`}
        />
        <label htmlFor={`${ids}-file`} className="text-xs text-asst-faint">
          Or add story files
        </label>
        <input
          id={`${ids}-file`}
          type="file"
          multiple
          accept=".feature,.md,.markdown,.txt,text/*"
          disabled={disabled}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            void readStoryFiles(files).then(({ read, skipped: unreadable }) => {
              onChange((current) => withStoryFiles(current, read));
              setSkipped(unreadable);
            });
          }}
          className="text-xs"
        />
        {draft.sources.length === 0 ? null : <p className="text-xs text-asst-muted">From {draft.sources.join(", ")}</p>}
        {skipped.length === 0 ? null : (
          <p role="alert" className="text-xs text-asst-error">
            Could not read {skipped.join(", ")}; {skipped.length === 1 ? "it was" : "they were"} left out.
          </p>
        )}
      </div>
    </div>
  );
}
