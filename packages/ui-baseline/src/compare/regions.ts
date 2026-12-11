import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Box, BoxesFile } from "../capture/boxes.ts";

// A finding is drawn on at most this many places on each screenshot: a repeated "Remove" link marks
// every one, but a page of them would bury the screenshot
const MAX_RECTS = 20;

// A capture's boxes.json with its text normalised as the comparison normalised the page, or null
// for a capture recorded before positions were
export async function readBoxes(dir: string, normaliseText: (text: string) => string): Promise<Box[] | null> {
  const file = await readFile(path.join(dir, "boxes.json"), "utf-8").catch(() => null);
  if (file === null) {
    return null;
  }
  const { boxes } = JSON.parse(file) as BoxesFile;
  return boxes.map((box) => (box.text === undefined ? box : { ...box, text: normaliseText(box.text) }));
}

// Where on each side's screenshot the elements a finding is about are
export function locate(refs: ElementRef[], boxes: { source: Box[] | null; target: Box[] | null }): Regions {
  const on = (side: "source" | "target") => {
    const found = refs.filter((ref) => ref.side === side).flatMap((ref) => (boxes[side] ?? []).filter((box) => matches(box, ref)));
    const unique = [...new Map(found.map((box) => [`${box.x},${box.y},${box.width},${box.height}`, box])).values()];
    return unique.slice(0, MAX_RECTS).map(({ x, y, width, height }) => ({ x, y, width, height }));
  };
  return { source: on("source"), target: on("target") };
}

function matches(box: Box, ref: ElementRef): boolean {
  if (box.role !== ref.role || Boolean(box.frame) !== Boolean(ref.frame)) {
    return false;
  }
  if (ref.table !== undefined && box.table !== ref.table) {
    return false;
  }
  return ref.text === undefined || box.text === ref.text;
}

// An element a finding is about, on one side: what the comparison looks for in boxes.json
export interface ElementRef {
  side: "source" | "target";
  role: Box["role"];
  text?: string;
  table?: number;
  frame?: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Regions {
  source: Rect[];
  target: Rect[];
}
