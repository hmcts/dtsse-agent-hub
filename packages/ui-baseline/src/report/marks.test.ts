// @vitest-environment jsdom
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Finding } from "../compare/compare.ts";
import { markedFindings, markNumber, marksSvg, notLocated, screenshotSize } from "./marks.ts";

const rect = (y: number) => ({ x: 10, y, width: 200, height: 30 });
const finding = (category: string, change: string, regions?: Finding["regions"]): Finding => ({ category, change, detail: `"${category} ${change}"`, regions });

// A PNG's signature and IHDR chunk, which is all screenshotSize reads
function pngHeader(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

describe("markedFindings", () => {
  it("should number the located findings as the report lists them, differences by category and then the frame", () => {
    // Arrange
    const text = finding("text", "missing", { source: [rect(300)], target: [] });
    const frame = finding("frame", "extra", { source: [], target: [rect(0)] });
    const heading = finding("heading", "extra", { source: [], target: [rect(100)] });
    const secondText = finding("text", "extra", { source: [], target: [rect(400)] });
    const unplaced = finding("link", "missing", { source: [], target: [] });
    const page = finding("page", "title");

    // Act
    const marked = markedFindings({ findings: [text, frame, heading, unplaced, secondText, page] });

    // Assert
    expect(marked.map((m) => [m.number, m.finding])).toEqual([
      [1, text],
      [2, secondText],
      [3, heading],
      [4, frame]
    ]);
    expect(marked.map((m) => m.anchor)).toEqual(["source", "target", "target", "target"]);
    expect(markNumber(marked, heading)).toBe(3);
    expect(markNumber(marked, page)).toBeNull();
  });

  it("should mark nothing when there is no result", () => {
    // Act and Assert
    expect(markedFindings(null)).toEqual([]);
  });

  it("should leave out findings marked only on a side that is not drawn", () => {
    // Arrange
    const onlyReference = finding("heading", "missing", { source: [rect(100)], target: [] });
    const onBoth = finding("heading", "level", { source: [rect(100)], target: [rect(120)] });

    // Act
    const marked = markedFindings({ findings: [onlyReference, onBoth] }, ["target"]);

    // Assert
    expect(marked).toEqual([{ number: 1, finding: onBoth, anchor: "target" }]);
  });
});

describe("notLocated", () => {
  it("should say a finding about something on the page could not be found, but not one about the page as a whole", () => {
    // Arrange
    const unplaced = finding("link", "missing", { source: [], target: [] });
    const placed = finding("link", "extra", { source: [], target: [rect(10)] });

    // Act and Assert
    expect(notLocated(unplaced)).toBe(true);
    expect(notLocated(placed)).toBe(false);
    expect(notLocated(placed, ["source"])).toBe(true);
    expect(notLocated(finding("page", "title"))).toBe(false);
  });
});

describe("marksSvg", () => {
  it("should draw each place a finding is on its side, numbered, with its kind of change in the line and not only the colour", () => {
    // Arrange
    const missing = finding("heading", "missing", { source: [rect(100), rect(500)], target: [] });
    const level = finding("heading", "level", { source: [rect(200)], target: [rect(210)] });
    const frame = finding("frame", "missing", { source: [rect(0)], target: [] });
    const marked = markedFindings({ findings: [missing, level, frame] });

    // Act
    document.body.innerHTML = marksSvg({ size: { width: 1280, height: 2000 }, marked, side: "source", ids: "en" });

    // Assert
    const svg = document.querySelector("svg") as SVGSVGElement;
    const attribute = (selector: string, name: string) => svg.querySelector(selector)?.getAttribute(name) ?? null;
    expect(svg.getAttribute("viewBox")).toBe("0 0 1280 2000");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect([...svg.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["#finding-en-1", "#finding-en-2", "#finding-en-3"]);
    expect(svg.querySelectorAll("a")[0].querySelectorAll('rect[stroke="#d4351c"]')).toHaveLength(2);
    expect(attribute("#mark-en-1", "stroke-dasharray")).toBe("10 6");
    expect(attribute("#mark-en-1", "y")).toBe("96");
    expect(attribute("#mark-en-2", "stroke-dasharray")).toBe("2 5");
    expect(attribute("#mark-en-3", "stroke")).toBe("#505a5f");
    expect([...svg.querySelectorAll("text")].map((t) => t.textContent)).toEqual(["1", "2", "3"]);
  });

  it("should anchor a finding marked on both sides on the first, and draw only what is on the side asked for", () => {
    // Arrange
    const level = finding("heading", "level", { source: [rect(200)], target: [rect(210)] });
    const extra = finding("link", "extra", { source: [], target: [rect(300)] });
    const marked = markedFindings({ findings: [level, extra] });

    // Act
    document.body.innerHTML = marksSvg({ size: { width: 1280, height: 2000 }, marked, side: "target", ids: "cy" });

    // Assert
    const rects = [...document.querySelectorAll('rect:not([stroke="#fff"])')];
    expect(rects).toHaveLength(2);
    expect(rects[0].getAttribute("id")).toBeNull();
    expect(rects[1].getAttribute("id")).toBe("mark-cy-2");
    expect(rects[1].getAttribute("stroke-dasharray")).toBeNull();
  });
});

describe("screenshotSize", () => {
  it("should give page.png's size in CSS pixels when the capture recorded positions, and null when it did not", async () => {
    // Arrange
    const marked = await mkdtemp(path.join(tmpdir(), "marks-"));
    await writeFile(path.join(marked, "page.png"), pngHeader(2560, 4000));
    await writeFile(path.join(marked, "boxes.json"), JSON.stringify({ scale: 2, width: 1280, height: 2000, boxes: [] }));
    const unmarked = await mkdtemp(path.join(tmpdir(), "marks-"));
    await writeFile(path.join(unmarked, "page.png"), pngHeader(1280, 2000));

    // Act and Assert
    expect(screenshotSize(marked)).toEqual({ width: 1280, height: 2000 });
    expect(screenshotSize(unmarked)).toBeNull();
  });

  it("should give null when page.png is not a PNG", async () => {
    // Arrange
    const dir = await mkdtemp(path.join(tmpdir(), "marks-"));
    await writeFile(path.join(dir, "page.png"), Buffer.alloc(24));
    await writeFile(path.join(dir, "boxes.json"), JSON.stringify({ scale: 1, width: 1, height: 1, boxes: [] }));

    // Act and Assert
    expect(screenshotSize(dir)).toBeNull();
  });
});
