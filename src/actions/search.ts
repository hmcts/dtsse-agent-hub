import { MAX_TERM, MAX_TERMS } from "../assistant/search.ts";

/** A word shorter than this once its punctuation is gone is dropped: one letter is in a great many actions, so it narrows nothing. */
const MIN_WORD = 2;

/**
 * The words a query looks for, lower-cased and without repeats, in the order typed.
 *
 * Each word is reduced to its letters and digits the way the `search` column is (`20270109090000_agent_action`)
 * before it is judged, so `a.` is dropped like `a` and `&&` is not a word at all; and the cap on how many words are
 * kept counts only the ones that survive, so punctuation cannot use up the budget. An empty list means no text filter.
 */
export function searchWords(query: string): string[] {
  const words: string[] = [];
  for (const raw of query.toLowerCase().split(/\s+/)) {
    const word = raw
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .slice(0, MAX_TERM)
      .trim();
    if (word.replaceAll(" ", "").length >= MIN_WORD && !words.includes(word)) {
      words.push(word);
    }
    if (words.length === MAX_TERMS) {
      break;
    }
  }
  return words;
}
