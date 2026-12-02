import { notFound } from "next/navigation";
import { visualRegressionEnabled } from "@/visual-regression/settings";

/** Not found while the visual regression tool is off, so its pages say nothing about a feature that is not there. */
export function requireVisualRegression(): void {
  if (!visualRegressionEnabled()) {
    notFound();
  }
}
