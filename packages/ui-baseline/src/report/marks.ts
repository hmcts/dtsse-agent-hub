import { closeSync, existsSync, openSync, readFileSync, readSync } from "node:fs";
import path from "node:path";
import { type Finding, NOT_DECIDING, type PairResult } from "../compare/compare.ts";
import type { Regions } from "../compare/regions.ts";

// The marks drawn over a reference or target screenshot where the comparison found a difference: a
// numbered outline round each place a finding is, matching a number in the page's list of findings.

/** A side of the comparison, as the findings' regions name it. */
export type MarkSide = keyof Regions;

export interface Marked {
  number: number;
  finding: Finding & { regions: Regions };
  /** The first drawn side the finding is marked on, which its number in the list leads to. */
  anchor: MarkSide;
}

/**
 * How a screenshot is marked when it is one side of a comparison: the pair's result, which side it is,
 * what makes its marks' ids unique on the page, and which sides the page draws.
 */
export interface Marking {
  result: PairResult | null;
  side: MarkSide;
  ids: string;
  sides?: MarkSide[];
}

/** How the findings list is numbered to match the marks: `ids` and `sides` as `Marking` has them. */
export interface Numbering {
  ids: string;
  sides?: MarkSide[];
  marked: Marked[];
}

const BOTH: MarkSide[] = ["source", "target"];
const PADDING = 4;
const DIFFERENCE_COLOUR = "#d4351c";
const FRAME_COLOUR = "#505a5f";
// Missing (only in the reference) dashed, extra (only in the target) solid, anything else changed
// dotted, so the kind of change does not rest on colour alone
const DASHES: Readonly<Record<string, string>> = { missing: "10 6", extra: "", changed: "2 5" };

/** What the marks mean, in words. */
export const MARKS_KEY =
  "Numbered marks match the findings below. Dashed: only in the reference (missing from the target). Solid: only in the target. Dotted: changed. Grey marks are in the header, banners or footer.";

/**
 * The findings marked on the screenshots drawn, numbered in the order the report lists them: the
 * differences grouped by category, then the header, banners and footer.
 */
export function markedFindings(result: Pick<PairResult, "findings"> | null | undefined, sides: MarkSide[] = BOTH): Marked[] {
  if (!result?.findings) {
    return [];
  }
  const differences = result.findings.filter((f) => !NOT_DECIDING.has(f.category));
  const categories = [...new Set(differences.map((f) => f.category))];
  const listed = [
    ...categories.flatMap((category) => differences.filter((f) => f.category === category)),
    ...result.findings.filter((f) => f.category === "frame")
  ];
  const anchored = listed.filter(hasRegions).flatMap((finding) => {
    const anchor = sides.find((side) => finding.regions[side].length);
    return anchor ? [{ finding, anchor }] : [];
  });
  return anchored.map(({ finding, anchor }, index) => ({ number: index + 1, finding, anchor }));
}

function hasRegions(finding: Finding): finding is Marked["finding"] {
  return finding.regions !== undefined;
}

/** The number a finding is marked with, or null when it is not marked. */
export function markNumber(marked: readonly Marked[], finding: Finding): number | null {
  return marked.find((m) => m.finding === finding)?.number ?? null;
}

/** Whether a finding is about something on the page that neither drawn screenshot shows where it is. */
export function notLocated(finding: Finding, sides: MarkSide[] = BOTH): boolean {
  return Boolean(finding.regions) && sides.every((side) => !finding.regions?.[side]?.length);
}

/**
 * A capture's screenshot size in CSS pixels, from page.png's header and boxes.json's scale, or null
 * when either is missing: a capture recorded without positions is shown unmarked.
 */
export function screenshotSize(dir: string): { width: number; height: number } | null {
  const png = path.join(dir, "page.png");
  const boxes = path.join(dir, "boxes.json");
  if (!(existsSync(png) && existsSync(boxes))) {
    return null;
  }
  const header = Buffer.alloc(24);
  const fd = openSync(png, "r");
  try {
    readSync(fd, header, 0, 24, 0);
  } finally {
    closeSync(fd);
  }
  if (header.toString("latin1", 12, 16) !== "IHDR") {
    return null;
  }
  const { scale = 1 } = JSON.parse(readFileSync(boxes, "utf-8")) as { scale?: number };
  return { width: header.readUInt32BE(16) / scale, height: header.readUInt32BE(20) / scale };
}

/**
 * An SVG the size of the screenshot, to lay over it, with the marks for one side. `ids` makes the
 * marks' ids unique on the page (a page has a pair per language); marks link to "finding-<ids>-<n>"
 * and the anchor of each is "mark-<ids>-<n>". Hidden from screen readers: the list says it all.
 */
export function marksSvg(options: { size: { width: number; height: number }; marked: readonly Marked[]; side: MarkSide; ids: string }): string {
  const { size, marked, side, ids } = options;
  const radius = Math.max(10, Math.round(size.width / 50));
  const shapes = marked
    .filter((m) => m.finding.regions[side]?.length)
    .map((m) => {
      const regions = m.finding.regions[side];
      const isFrame = m.finding.category === "frame";
      const colour = isFrame ? FRAME_COLOUR : DIFFERENCE_COLOUR;
      const dashes = DASHES[m.finding.change] ?? DASHES.changed;
      const width = isFrame ? 2 : 3;
      const rects = regions.map((r, index) => {
        const id = index === 0 && m.anchor === side ? ` id="mark-${ids}-${m.number}"` : "";
        const box = `x="${r.x - PADDING}" y="${r.y - PADDING}" width="${r.width + 2 * PADDING}" height="${r.height + 2 * PADDING}" rx="8" fill="none" vector-effect="non-scaling-stroke"`;
        // A white halo under the outline, so it shows on a dark header as well as a white page
        const halo = `<rect ${box} stroke="#fff" stroke-opacity="0.85" stroke-width="${width + 3}"/>`;
        const dasharray = dashes ? ` stroke-dasharray="${dashes}"` : "";
        return `${halo}<rect${id} ${box} stroke="${colour}" stroke-width="${width}"${dasharray}/>`;
      });
      // The number sits beside the outline, to its left where there is room and otherwise to its
      // right, so it covers as little of the page as it can
      const [first] = regions;
      const left = first.x - PADDING - radius - 2;
      const right = first.x + first.width + PADDING + radius + 2;
      const cx = clamp(left >= radius ? left : right, radius, size.width - radius);
      const cy = clamp(first.y + first.height / 2, radius, size.height - radius);
      const badge = `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${colour}"/><text x="${cx}" y="${cy}" fill="#fff" font-family="arial, sans-serif" font-weight="700" font-size="${Math.round(radius * 1.2)}" text-anchor="middle" dominant-baseline="central">${m.number}</text>`;
      return `<a href="#finding-${ids}-${m.number}" tabindex="-1">${rects.join("")}${badge}</a>`;
    });
  return `<svg class="parity-marks" viewBox="0 0 ${size.width} ${size.height}" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">${shapes.join("")}</svg>`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
