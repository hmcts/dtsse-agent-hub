import { describe, expect, it } from "vitest";
import { MAX_TERM, MAX_TERMS } from "../assistant/search.ts";
import { searchWords } from "./search.ts";

describe("searchWords", () => {
  it("should lower-case, de-duplicate and keep the order when words repeat", () => {
    expect(searchWords("Yarn  lint YARN")).toEqual(["yarn", "lint"]);
  });

  it("should drop a one-letter word whether or not it carries punctuation", () => {
    expect(searchWords("a a. (b) yarn")).toEqual(["yarn"]);
  });

  it("should drop a word of punctuation alone", () => {
    expect(searchWords("&& -- yarn")).toEqual(["yarn"]);
  });

  it("should give no words when nothing is left", () => {
    expect(searchWords("& a .")).toEqual([]);
    expect(searchWords("")).toEqual([]);
  });

  it("should keep a hyphenated or dotted word as its parts when the punctuation is inside it", () => {
    expect(searchWords("pcs-api Claim.java")).toEqual(["pcs api", "claim java"]);
  });

  it("should not let punctuation use up the term budget when there are more words than the cap", () => {
    const junk = Array.from({ length: 10 }, () => "&&").join(" ");
    const words = Array.from({ length: MAX_TERMS + 2 }, (_, index) => `word${index}`);

    expect(searchWords(`${junk} ${words.join(" ")}`)).toEqual(words.slice(0, MAX_TERMS));
  });

  it("should cut a word to the term limit when it is longer", () => {
    expect(searchWords("x".repeat(MAX_TERM + 20))).toEqual(["x".repeat(MAX_TERM)]);
  });

  it("should treat a backslash as a separator when a path is typed", () => {
    expect(searchWords("src\\main")).toEqual(["src main"]);
  });
});
