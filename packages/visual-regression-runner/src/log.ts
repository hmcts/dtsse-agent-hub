import { scrub } from "@hmcts-cft/scenario-runner/src/template.ts";

/** How much of the end of the log the runner sends the hub; the hub keeps as much. */
export const LOG_TAIL_CHARS = 64 * 1024;

export interface RunLog {
  line: (text: string) => void;
  /** The end of the log, with every secret value replaced. */
  tail: () => string;
}

/** A log written to standard output, for the Job's own log, and kept in part for the hub, never with a secret in it. */
export function createRunLog(
  secrets: () => readonly string[],
  write: (text: string) => void = (text) => process.stdout.write(text),
  now = () => new Date()
): RunLog {
  let kept = "";
  return {
    line: (text) => {
      const entry = `${now().toISOString()} ${scrub(text, secrets())}\n`;
      write(entry);
      kept = (kept + entry).slice(-LOG_TAIL_CHARS);
    },
    tail: () => kept
  };
}
