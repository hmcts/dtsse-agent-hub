"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReviewerScenario } from "@/feedback/reviewer-run-store";
import { type ReviewApi, ReviewRequestFailed } from "./reviewClient";

/** How often a run being set up is asked how far it has got. */
export const RUN_POLL_MS = 1000;

/** Polls in a row that may fail before the page gives up on a run it can no longer read. */
const MAX_POLL_FAILURES = 3;

export type ScenarioRunState =
  | { phase: "idle" }
  | { phase: "running"; scenario: ReviewerScenario; steps: string[]; stepCount: number }
  | { phase: "failed"; scenario: ReviewerScenario; error: string };

function messageOf(error: unknown): string {
  return error instanceof ReviewRequestFailed ? error.message : "Something went wrong. Try again.";
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Starts a scenario's run and follows it to its end: the steps as the runner begins them, then `onReady` with the run
 * once its cookies are waiting, or a failure to show. The run goes on in the hub whatever this page does, so a run
 * abandoned for another is simply no longer followed.
 */
export function useScenarioRun(
  api: Pick<ReviewApi, "startScenarioRun" | "scenarioRun">,
  onReady: (scenario: ReviewerScenario, runId: string) => void,
  wait: (ms: number) => Promise<void> = pause
): { state: ScenarioRunState; start: (scenario: ReviewerScenario) => void; reset: () => void } {
  const [state, setState] = useState<ScenarioRunState>({ phase: "idle" });
  const current = useRef(0);
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(
    () => () => {
      current.current += 1;
    },
    []
  );

  const start = useCallback(
    (scenario: ReviewerScenario) => {
      current.current += 1;
      const mine = current.current;
      const live = () => current.current === mine;
      setState({ phase: "running", scenario, steps: [], stepCount: 0 });
      void (async () => {
        try {
          let run = await api.startScenarioRun(scenario.id);
          let failures = 0;
          for (;;) {
            if (!live()) {
              return;
            }
            if (run.status === "ready") {
              ready.current(scenario, run.id);
              setState({ phase: "idle" });
              return;
            }
            if (run.status === "failed" || run.status === "consumed") {
              setState({
                phase: "failed",
                scenario,
                error: run.error === null ? "The scenario could not be set up. Try again." : run.error.charAt(0).toUpperCase() + run.error.slice(1)
              });
              return;
            }
            setState({ phase: "running", scenario, steps: run.steps, stepCount: run.stepCount });
            await wait(RUN_POLL_MS);
            try {
              run = await api.scenarioRun(scenario.id, run.id);
              failures = 0;
            } catch (error) {
              failures += 1;
              if (failures >= MAX_POLL_FAILURES || (error instanceof ReviewRequestFailed && error.status === 404)) {
                throw error;
              }
            }
          }
        } catch (error) {
          if (live()) {
            setState({ phase: "failed", scenario, error: messageOf(error) });
          }
        }
      })();
    },
    [api, wait]
  );

  const reset = useCallback(() => {
    current.current += 1;
    setState({ phase: "idle" });
  }, []);

  return { state, start, reset };
}
