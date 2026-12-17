// What every report page is drawn with (views/report-page.njk): its sections, the navigation they
// make, and what goes in the footer.

/** The sections a report may have; one that needs something the run did not produce is left out. */
export interface ReportSections {
  comparison: boolean;
  accessibility: boolean;
  lists: boolean;
  pages: boolean;
  journeys: boolean;
  pdfs: boolean;
  excel: boolean;
}

interface Section {
  href: string;
  text: string;
  needs?: keyof ReportSections;
}

interface Menu {
  text: string;
  items: Section[];
}

// The report's sections, in order. The pages it captured are under one menu and its files under
// another; a section's own pages (a list, a page, a journey, a file) count as being in it, and a menu
// with nothing in it is left out.
const SECTIONS: (Section | Menu)[] = [
  { href: "index.html", text: "Overview" },
  { href: "comparison.html", text: "Comparison", needs: "comparison" },
  { href: "accessibility.html", text: "Accessibility", needs: "accessibility" },
  {
    text: "Pages",
    items: [
      { href: "lists.html", text: "List pages", needs: "lists" },
      { href: "pages.html", text: "Other pages", needs: "pages" },
      { href: "journeys.html", text: "Journeys", needs: "journeys" }
    ]
  },
  {
    text: "Files",
    items: [
      { href: "pdfs.html", text: "PDF files", needs: "pdfs" },
      { href: "excel.html", text: "Excel files", needs: "excel" }
    ]
  }
];

export interface NavigationLink {
  text: string;
  href: string;
  active: boolean;
  ariaCurrent: "page" | "true";
}

export type NavigationItem = NavigationLink | { text: string; items: NavigationLink[] };

export interface ReportPageContext {
  title: string;
  body: string;
  up: string;
  navigation: NavigationItem[];
  footerMeta: string;
  filterScript: string;
}

/**
 * The context views/report-page.njk is rendered with. depth is how many folders below the report's
 * root the page is; active the section it is in (its file name); has which optional sections exist.
 */
export function reportPageContext(options: {
  title: string;
  body: string;
  depth: number;
  active: string;
  has: ReportSections;
  footerMeta: string;
  filterScript: string;
}): ReportPageContext {
  const { title, body, depth, active, has, footerMeta, filterScript } = options;
  // ./ rather than nothing at the root, as a module script is only loaded from a path that starts with one
  const up = depth ? "../".repeat(depth) : "./";
  // The page itself is "page"; one inside a section, such as a list's page, is "true"
  const link = (item: Section): NavigationLink => ({
    text: item.text,
    href: `${up}${item.href}`,
    active: active === item.href,
    ariaCurrent: depth === 0 ? "page" : "true"
  });
  const present = (item: Section) => item.needs === undefined || has[item.needs];
  const navigation = SECTIONS.flatMap((section): NavigationItem[] => {
    if ("items" in section) {
      const items = section.items.filter(present).map(link);
      return items.length ? [{ text: section.text, items }] : [];
    }
    return present(section) ? [link(section)] : [];
  });
  return { title, body, up, navigation, footerMeta, filterScript };
}

/** The footer's line about where the report came from, as HTML: `baselineRecordedAt` is escaped by the caller. */
export function footerMeta(baselineRecordedAt: string | null): string {
  return `Written by the hub's visual regression tool from its captures; not a deployed service.${baselineRecordedAt ? ` Baseline recorded ${baselineRecordedAt}.` : ""}`;
}
