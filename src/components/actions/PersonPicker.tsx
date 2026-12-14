"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MIN_PEOPLE_QUERY } from "@/access/rules";
import { FIELD } from "@/components/actions/look";
import { useSuggestions } from "@/components/useSuggestions";

export interface PickedPerson {
  oid: string;
  name: string;
}

interface Candidate extends PickedPerson {
  email: string | null;
}

const NOT_PICKED = "Choose a person from the list, or clear the box.";
const SMALL_BUTTON = "rounded-md border border-hub-line px-2 py-0.5 text-[13px] text-hub-text hover:bg-hub-raised";

/**
 * The action log's person filter, for a reader: a name box that suggests as it is typed, from the people the hub
 * knows, and the choice it submits as `person` with the rest of the form. Nothing chosen is everyone. `self` is
 * offered as its own button, because the lookup finds a reader like anyone else but typing one's own name to see
 * one's own actions is a detour.
 */
export function PersonPicker({ initial, self }: { initial: PickedPerson | null; self: PickedPerson }) {
  const ids = useId();
  const listId = `${ids}-people`;
  const [chosen, setChosen] = useState<PickedPerson | null>(initial);
  const suggestions = useSuggestions<Candidate>({
    path: "/api/ui/people?for=actions",
    field: "people",
    minQuery: MIN_PEOPLE_QUERY,
    onChoose: (person) => {
      setChosen({ oid: person.oid, name: person.name });
      suggestions.clear();
    }
  });
  const { shown, open, current } = suggestions;
  const box = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState(false);
  const unpicked = suggestions.query.trim() !== "";

  // Text left in the box is not a choice, and submitting it would silently keep the previous one, so the form is not
  // submitted until the box is cleared or a person is picked.
  useEffect(() => {
    box.current?.setCustomValidity(unpicked ? NOT_PICKED : "");
    if (!unpicked) {
      setRefused(false);
    }
  }, [unpicked]);
  const optionId = (index: number) => `${ids}-option-${index}`;

  return (
    <div className="flex min-w-[16rem] flex-col gap-1">
      <label htmlFor={`${ids}-who`} className="text-[13px] text-hub-muted">
        Person
      </label>
      <input type="hidden" name="person" value={chosen?.oid ?? ""} />
      <div className="relative">
        <input
          ref={box}
          id={`${ids}-who`}
          onInvalid={() => setRefused(true)}
          aria-describedby={`${ids}-note`}
          value={suggestions.query}
          autoComplete="off"
          placeholder="Search by name"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open ? optionId(current) : undefined}
          onChange={(event) => suggestions.setQuery(event.target.value)}
          onKeyDown={suggestions.onKeyDown}
          className={`w-full ${FIELD}`}
        />
        <div
          id={listId}
          role="listbox"
          aria-label="People"
          hidden={!open}
          className={`${open ? "flex" : "hidden"} absolute left-0 right-0 top-[calc(100%+4px)] z-10 max-h-56 flex-col overflow-y-auto rounded-md border border-hub-line bg-hub-raised p-1 shadow-2xl`}
        >
          {open
            ? shown.map((candidate, index) => (
                <div
                  key={candidate.oid}
                  id={optionId(index)}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === current}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => suggestions.choose(candidate)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      suggestions.choose(candidate);
                    }
                  }}
                  className={`flex cursor-pointer flex-col rounded-md px-2.5 py-1.5 text-left text-[14px] ${index === current ? "bg-hub-active text-white" : ""}`}
                >
                  <span>{candidate.name}</span>
                  {candidate.email === null ? null : <span className="text-xs text-hub-muted">{candidate.email}</span>}
                </div>
              ))
            : null}
        </div>
      </div>
      <p className="flex flex-wrap items-center gap-2 text-[13px] text-hub-muted">
        <span>
          Showing <strong className="font-semibold text-hub-text">{chosen === null ? "everyone" : chosen.name}</strong>.
        </span>
        {chosen === null ? null : (
          <button
            type="button"
            onClick={() => {
              setChosen(null);
              suggestions.clear();
            }}
            className={SMALL_BUTTON}
          >
            Show everyone
          </button>
        )}
        {chosen?.oid === self.oid ? null : (
          <button
            type="button"
            onClick={() => {
              setChosen(self);
              suggestions.clear();
            }}
            className={SMALL_BUTTON}
          >
            Show only me
          </button>
        )}
      </p>
      <p
        id={`${ids}-note`}
        aria-live="polite"
        className={`text-[13px] ${refused && unpicked ? "text-red-400" : suggestions.status === "failed" ? "text-red-400" : "text-hub-muted"}`}
      >
        {refused && unpicked
          ? NOT_PICKED
          : suggestions.status === "failed"
            ? "Search is not working just now. Try again."
            : suggestions.status === "short"
              ? `Type at least ${MIN_PEOPLE_QUERY} letters.`
              : suggestions.status === "answered" && shown.length === 0
                ? "Nobody who has used the hub matches."
                : null}
      </p>
    </div>
  );
}
