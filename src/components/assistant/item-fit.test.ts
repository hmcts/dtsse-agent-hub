import { describe, expect, it } from "vitest";
import { fitItems } from "@/components/assistant/item-fit";

const base = { overflowWidth: 50, gap: 10, current: -1, currentMin: 0 };

describe("fitItems", () => {
  it("should show every item and hide none when they fit without the overflow button", () => {
    expect(fitItems({ ...base, widths: [100, 100, 100], available: 320 })).toEqual({ shown: [0, 1, 2], hidden: [] });
  });

  it("should show the items that fit beside the overflow button, in order, and hide the rest", () => {
    // 300 less the 50 and the gap before the overflow button leaves 240: two items and the gap between them.
    expect(fitItems({ ...base, widths: [100, 100, 100, 100], available: 300 })).toEqual({ shown: [0, 1], hidden: [2, 3] });
  });

  it("should put the open item in the last place shown when it would otherwise be hidden", () => {
    expect(fitItems({ ...base, widths: [100, 100, 100, 100], available: 300, current: 3 })).toEqual({ shown: [0, 3], hidden: [1, 2] });
  });

  it("should leave the order alone when the open item already fits", () => {
    expect(fitItems({ ...base, widths: [100, 100, 100, 100], available: 300, current: 1 })).toEqual({ shown: [0, 1], hidden: [2, 3] });
  });

  it("should show only the open item when not even the first fits beside the overflow button", () => {
    expect(fitItems({ ...base, widths: [100, 100], available: 120, current: 1 })).toEqual({ shown: [1], hidden: [0] });
  });

  it("should keep the open item, to shrink, when the room holds it at its narrowest though not at its full width", () => {
    // Room is 60: too little for the open item's 100, enough for its 60 at the narrowest.
    expect(fitItems({ ...base, widths: [100, 100], available: 120, current: 1, currentMin: 60 })).toEqual({ shown: [1], hidden: [0] });
  });

  it("should put the open item in the menu too when the room does not hold it even at its narrowest", () => {
    // Room is 60, the open item's narrowest 72: a button there would spill out of the row over the header.
    expect(fitItems({ ...base, widths: [100, 100], available: 120, current: 1, currentMin: 72 })).toEqual({ shown: [], hidden: [0, 1] });
  });

  it("should keep the open item when it fits at full width, whatever its narrowest", () => {
    expect(fitItems({ ...base, widths: [100, 40], available: 120, current: 1, currentMin: 72 })).toEqual({ shown: [1], hidden: [0] });
  });

  it("should show no item when not even the first fits and none is open", () => {
    expect(fitItems({ ...base, widths: [100, 100], available: 120 })).toEqual({ shown: [], hidden: [0, 1] });
  });

  it("should drop trailing items until the open item fits beside those shown", () => {
    // Room is 240: the open item's 200 leaves space for no other item, though one fit before it took the last place.
    expect(fitItems({ ...base, widths: [100, 100, 100, 200], available: 300, current: 3 })).toEqual({ shown: [3], hidden: [0, 1, 2] });
  });

  it("should show nothing when there are no items", () => {
    expect(fitItems({ ...base, widths: [], available: 0 })).toEqual({ shown: [], hidden: [] });
  });
});
