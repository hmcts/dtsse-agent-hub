import { describe, expect, it } from "vitest";
import { demoImageNames, demoImagePath, demoImageType, sniffDemoImage } from "./scenario-demo.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);

describe("demoImageType", () => {
  it.each([
    ["s01.png", "image/png"],
    ["s01.jpg", "image/jpeg"],
    ["s01.jpeg", "image/jpeg"],
    ["s01.webp", "image/webp"]
  ])("should say %s is %s", (name, type) => {
    expect(demoImageType(name)).toBe(type);
  });

  it("should say nothing of a name the demo cannot hold", () => {
    expect(demoImageType("s01.gif")).toBeUndefined();
    expect(demoImageType("../s01.png")).toBeUndefined();
  });
});

describe("sniffDemoImage", () => {
  it("should know a PNG, a JPEG and a WebP by their bytes", () => {
    expect(sniffDemoImage(PNG)).toBe("image/png");
    expect(sniffDemoImage(JPEG)).toBe("image/jpeg");
    expect(sniffDemoImage(WEBP)).toBe("image/webp");
  });

  it("should know nothing of other bytes, or too few", () => {
    expect(sniffDemoImage(new TextEncoder().encode("<svg></svg>"))).toBeUndefined();
    expect(sniffDemoImage(new Uint8Array([0x89, 0x50]))).toBeUndefined();
    expect(sniffDemoImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]))).toBeUndefined();
  });
});

describe("demoImagePath", () => {
  it("should put a picture under its project and scenario", () => {
    expect(demoImagePath("p1", "s1", "s01.png")).toBe("p1/scenario-demo/s1/s01.png");
  });
});

describe("demoImageNames", () => {
  it("should list every picture the steps show once", () => {
    const names = demoImageNames({
      sections: [{ steps: [{ say: "a", images: [{ name: "a.png" }, { name: "b.png" }] }, { do: "b" }] }, { steps: [{ say: "c", images: [{ name: "a.png" }] }] }]
    });
    expect([...names]).toEqual(["a.png", "b.png"]);
  });
});
