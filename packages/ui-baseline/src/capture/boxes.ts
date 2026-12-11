import type { Page } from "playwright";

// Where the things a comparison finds are on the page, in page.png's pixels: headings, links,
// buttons, form controls, tables, table rows and runs of text in the region, and the headings,
// links, buttons and controls around it (the frame). The comparison looks a finding up here by role
// and text to mark it on the screenshot; it never compares positions.
export function recordBoxes(page: Page, region: string): Promise<BoxesFile> {
  return page.evaluate(collectBoxes, region);
}

// Runs in the browser, so it uses nothing from outside itself
export function collectBoxes(regionSelector: string): BoxesFile {
  const MAX_TEXT_LENGTH = 500;
  const HEADING = "h1, h2, h3, h4, h5, h6, [role='heading']";
  const LINK = "a[href], [role='link']";
  const BUTTON = "button, input[type='submit'], input[type='button'], input[type='reset'], [role='button']";
  const CONTROL = "input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']), select, textarea";
  const TEXT = "p, li, dt, dd, legend, caption, span, div, strong, em, label, summary";
  const NAMED = `${HEADING}, ${LINK}, ${BUTTON}, label, table`;
  const regionElement = document.querySelector(regionSelector);
  const boxes: Box[] = [];
  // The helpers are an object's methods, not named functions: under tsx (esbuild's keepNames) a
  // named function is wrapped in a __name helper that does not exist in the page
  const at = {
    collapse(text: string | null | undefined) {
      return (text ?? "").replace(/\s+/g, " ").trim();
    },
    add(element: Element, box: Omit<Box, "x" | "y" | "width" | "height">) {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const inFrame = !regionElement?.contains(element);
      boxes.push({
        ...box,
        ...(inFrame ? { frame: true as const } : {}),
        x: Math.round(rect.left + window.scrollX),
        y: Math.round(rect.top + window.scrollY),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      });
    },
    nameOf(element: Element) {
      return at.collapse(element.getAttribute("aria-label")) || at.collapse(element.textContent) || at.collapse((element as HTMLInputElement).value);
    },
    labelOf(control: Element) {
      const labelledBy = control.getAttribute("aria-labelledby");
      if (labelledBy) {
        return at.collapse(
          labelledBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? "")
            .join(" ")
        );
      }
      return at.collapse(control.getAttribute("aria-label")) || at.collapse((control as HTMLInputElement).labels?.[0]?.textContent);
    },
    table(table: HTMLTableElement, index: number) {
      at.add(table, { role: "table", table: index });
      for (const row of table.querySelectorAll("tr")) {
        const cells = [...row.cells];
        // As the accessibility tree has it: a row of column headers names the columns
        const inHead = row.parentElement?.tagName === "THEAD";
        const isHeader = cells.length > 0 && cells.every((cell) => cell.tagName === "TH" && (inHead || cell.getAttribute("scope") === "col"));
        at.add(row, { role: isHeader ? "columns" : "row", table: index, text: cells.map((cell) => at.collapse(cell.textContent)).join(" | ") });
      }
    },
    // Text is the innermost element that holds it all, outside the elements above, which are found by name
    text(element: Element) {
      const text = at.collapse(element.textContent);
      const named = element.closest(NAMED) !== null;
      const tooLong = text.length > MAX_TEXT_LENGTH;
      const inChild = [...element.children].some((child) => at.collapse(child.textContent) === text);
      if (text && !named && !tooLong && !inChild) {
        at.add(element, { role: "text", text });
      }
    }
  };

  for (const heading of document.querySelectorAll(HEADING)) {
    at.add(heading, { role: "heading", text: at.nameOf(heading) });
  }
  for (const link of document.querySelectorAll(LINK)) {
    at.add(link, { role: "link", text: at.nameOf(link) });
  }
  for (const button of document.querySelectorAll(BUTTON)) {
    at.add(button, { role: "button", text: at.nameOf(button) });
  }
  for (const control of document.querySelectorAll(CONTROL)) {
    // A radio or checkbox is drawn by its label; a text box by the box itself
    const label = (control as HTMLInputElement).labels?.[0];
    const small = control.getBoundingClientRect().width < 40;
    at.add(small && label ? label : control, { role: "control", text: at.labelOf(control) });
  }

  if (regionElement) {
    for (const [index, table] of [...regionElement.querySelectorAll("table")].entries()) {
      at.table(table, index);
    }
    for (const element of regionElement.querySelectorAll(TEXT)) {
      at.text(element);
    }
  }

  const page = document.documentElement;
  return { scale: window.devicePixelRatio || 1, width: page.scrollWidth, height: page.scrollHeight, boxes };
}

export interface Box {
  role: BoxRole;
  text?: string;
  // Which table in the region, counting from 0, for a table and its rows
  table?: number;
  // Outside the compared region: the header, banners, navigation and footer
  frame?: true;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BoxRole = "heading" | "link" | "button" | "control" | "table" | "row" | "columns" | "text";

export interface BoxesFile {
  // Device pixels per CSS pixel: page.png is the page's size times this
  scale: number;
  width: number;
  height: number;
  boxes: Box[];
}
