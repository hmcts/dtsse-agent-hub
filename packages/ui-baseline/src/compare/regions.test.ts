import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Box } from "../capture/boxes.ts";
import { locate, readBoxes } from "./regions.ts";

const box = (role: Box["role"], text: string, y: number, extra: Partial<Box> = {}): Box => ({ role, text, x: 0, y, width: 100, height: 20, ...extra });

describe("locate", () => {
  it("should find each element by role and text on its own side only", () => {
    // Arrange
    const boxes = { source: [box("link", "Help", 10), box("text", "Help", 50)], target: [box("link", "Help", 30)] };

    // Act
    const regions = locate([{ side: "source", role: "link", text: "Help" }], boxes);

    // Assert
    expect(regions).toEqual({ source: [{ x: 0, y: 10, width: 100, height: 20 }], target: [] });
  });

  it("should keep the frame's elements and the region's apart, and tell tables apart", () => {
    // Arrange
    const boxes = {
      source: [box("link", "Home", 0, { frame: true }), box("link", "Home", 400), box("table", "", 600, { table: 1 }), box("table", "", 800, { table: 2 })],
      target: null
    };

    // Act
    const frame = locate([{ side: "source", role: "link", text: "Home", frame: true }], boxes);
    const table = locate([{ side: "source", role: "table", table: 2 }], boxes);

    // Assert
    expect(frame.source.map((rect) => rect.y)).toEqual([0]);
    expect(table.source.map((rect) => rect.y)).toEqual([800]);
  });

  it("should mark each place once, and at most twenty places on a side", () => {
    // Arrange
    const many = Array.from({ length: 30 }, (_, index) => box("button", "Remove", index * 40));
    const boxes = { source: many, target: [] };
    const ref = { side: "source" as const, role: "button" as const, text: "Remove" };

    // Act
    const regions = locate([ref, ref], boxes);

    // Assert
    expect(regions.source).toHaveLength(20);
    expect(new Set(regions.source.map((rect) => rect.y)).size).toBe(20);
  });
});

describe("readBoxes", () => {
  it("should normalise each box's text, and give null for a capture that recorded no positions", async () => {
    // Arrange
    const dir = await mkdtemp(path.join(tmpdir(), "regions-"));
    const empty = await mkdtemp(path.join(tmpdir(), "regions-"));
    await writeFile(
      path.join(dir, "boxes.json"),
      JSON.stringify({ scale: 1, width: 10, height: 10, boxes: [box("text", "ABC", 0), box("table", "", 5, { text: undefined })] })
    );

    // Act
    const boxes = await readBoxes(dir, (text) => text.toLowerCase());
    const none = await readBoxes(empty, (text) => text);

    // Assert
    expect(boxes?.map((b) => b.text)).toEqual(["abc", undefined]);
    expect(none).toBeNull();
  });
});
