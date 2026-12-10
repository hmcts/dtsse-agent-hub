/**
 * A scenario's demo script, as the presenter of a sprint demo reads it alongside the live prototype: numbered steps of
 * what to say and what to do, with the pictures each step shows. The pictures are in the project's feedback blobs
 * under the scenario, so deleting the project deletes them with everything else it holds.
 */

/** A picture's file name: lower case, digits and hyphens, and the extension of a type the review page shows. */
export const DEMO_IMAGE_NAME = /^[a-z0-9-]+\.(png|jpe?g|webp)$/;

export type DemoImageType = "image/png" | "image/jpeg" | "image/webp";

export interface DemoImage {
  name: string;
  caption?: string;
}

export interface DemoStep {
  say?: string;
  do?: string;
  check?: string;
  images?: DemoImage[];
}

export interface DemoSection {
  title?: string;
  steps: DemoStep[];
}

export interface ScenarioDemo {
  goLive?: string[];
  opening?: string;
  sections: DemoSection[];
}

/** The content type a picture's name says it is, or `undefined` for a name the demo cannot hold. */
export function demoImageType(name: string): DemoImageType | undefined {
  const match = DEMO_IMAGE_NAME.exec(name);
  if (match === null) {
    return undefined;
  }
  return match[1] === "png" ? "image/png" : match[1] === "webp" ? "image/webp" : "image/jpeg";
}

const startsWith = (bytes: Uint8Array, prefix: readonly number[], at = 0): boolean =>
  bytes.length >= at + prefix.length && prefix.every((byte, index) => bytes[at + index] === byte);

/**
 * What the bytes are by their signature, whatever they are called: the blob is served with the type its name says,
 * so a file whose bytes are something else is refused rather than stored under a type it is not.
 */
export function sniffDemoImage(bytes: Uint8Array): DemoImageType | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  // RIFF....WEBP
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return undefined;
}

/** Under the project's prefix, so the sweep that deletes a project's blobs deletes its demo pictures too. */
export function demoImagePath(projectId: string, scenarioId: string, name: string): string {
  return `${projectId}/scenario-demo/${scenarioId}/${name}`;
}

/** Every picture the demo's steps show, once each. */
export function demoImageNames(demo: ScenarioDemo): Set<string> {
  return new Set(demo.sections.flatMap((section) => section.steps.flatMap((step) => (step.images ?? []).map((image) => image.name))));
}
