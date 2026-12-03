/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalSession } from "@/assistant/local-session";
import type { ConversationLink, ConversationMark, PodSession } from "@/assistant/views";
import { ArtefactPanel } from "@/components/assistant/ArtefactPanel";
import { AssistantMarkdown, copyLabel } from "@/components/assistant/AssistantMarkdown";
import { AssistantRefresh } from "@/components/assistant/AssistantRefresh";
import { AssistantShell, SidebarToggle } from "@/components/assistant/AssistantShell";
import { ProductSelect } from "@/components/assistant/ProductSelect";
import type { ActionResult } from "@/web/action";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push }),
  usePathname: () => "/assistant",
  useSearchParams: () => new URLSearchParams(window.location.search)
}));

const hubHandlers = new Map<string, (data: unknown) => void>();
vi.mock("@/components/live/HubStream", () => ({
  useHubEvent: (type: string, handler: (data: unknown) => void) => hubHandlers.set(type, handler),
  useEndSession: () => () => undefined
}));

let narrow = false;

const SIDEBAR_KEY = "hmcts-assistant-sidebar-width";

function viewport(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

beforeEach(() => {
  narrow = false;
  viewport(1024);
  window.localStorage.clear();
  // biome-ignore lint/suspicious/noDocumentCookie: jsdom has no Cookie Store API, and the shell writes the cookie this way
  document.cookie = "asst_sidebar=; Path=/; Max-Age=0";
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    // The sidebar asks a `max-width` question and the settings dialog a `min-width` one, so `narrow` answers both
    // only once the polarity is read off the query. A stub that answered the same for every query would put the
    // dialog in its narrow interface on a 1024px screen.
    value: (query: string) => ({
      matches: query.includes("min-width") ? !narrow : narrow,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })
  });
});

afterEach(() => {
  cleanup();
  refresh.mockReset();
  push.mockReset();
  hubHandlers.clear();
  vi.useRealTimers();
});

function link(id: string, title: string, mark: ConversationMark = null): ConversationLink {
  return {
    kind: mark?.where === "computer" ? "local" : "cloud",
    id,
    title,
    product: "ccd",
    productLabel: "CCD",
    lastActiveAt: "2026-10-21T09:00:00.000Z",
    pinnedAt: null,
    mark
  };
}

/** A chat on the person's own computer, whose session is in one of the three states its mark carries. */
function onComputer(session: LocalSession): ConversationMark {
  return { where: "computer", session };
}

/** A chat on the person's assistant, whose session is in one of the four states its mark carries. */
function onAssistant(session: PodSession): ConversationMark {
  return { where: "assistant", session };
}

function shell(props: Partial<Parameters<typeof AssistantShell>[0]> = {}) {
  return (
    <AssistantShell
      now={Date.now()}
      viewerName="Alice Smith"
      groups={[
        { label: "Today", items: [link("a", "Event help"), link("b", "Story draft")] },
        { label: "Older", items: [link("c", "Old chat")] }
      ]}
      activeId="b"
      {...props}
    >
      <SidebarToggle />
      <p>page</p>
    </AssistantShell>
  );
}

function sidebar(): HTMLElement {
  return screen.getByRole("complementary", { name: "Conversations", hidden: true });
}

describe("AssistantShell", () => {
  it("should list the chats under their date headings and mark the open one when rendering the sidebar", () => {
    render(shell());

    const nav = screen.getByRole("navigation", { name: "Chats" });
    expect(
      within(nav)
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent)
    ).toEqual(["Today", "Older"]);
    expect(within(nav).getByRole("link", { name: "Story draft" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Story draft" }).getAttribute("href")).toBe("/assistant/b");
    expect(within(nav).getByRole("link", { name: "Event help" }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("link", { name: /New chat/ }).getAttribute("href")).toBe("/assistant");
    expect(screen.getByText("page")).toBeTruthy();
  });

  // The icon alone would say nothing to a screen reader, and where a chat runs is the one thing about it that is not
  // in its title: a local chat takes no files, cannot be stopped from here and answers only while the laptop is on.
  it("should mark a chat that is a session on the person's own computer, in words as well as an icon", () => {
    render(shell({ groups: [{ label: "Today", items: [link("a", "Event help"), link("b", "Fixing the sweep", onComputer("ready"))] }] }));

    const nav = screen.getByRole("navigation", { name: "Chats" });
    const row = within(nav).getByRole("link", { name: /On your computer/ });
    expect(row.getAttribute("href")).toBe("/assistant/b");
    // The words lead the title, so where the chat runs is the first thing read out rather than trailing it.
    expect(row.textContent).toBe("On your computer, ready: Fixing the sweep");
    expect(within(nav).getByRole("link", { name: "Event help" }).textContent).toBe("Event help");
  });

  // Colour is never the only thing carrying the state (WCAG 1.4.1): each of the three names itself in the row's own
  // accessible name, so a session that is not connected is not told apart from a working one by a hue alone.
  it.each([
    ["ready", "On your computer, ready"],
    ["working", "On your computer, working"],
    ["disconnected", "On your computer, not connected"]
  ] as const)("should name the state of a local chat's session in its row when it is %s", (session: LocalSession, words: string) => {
    render(shell({ groups: [{ label: "Today", items: [link("b", "Fixing the sweep", onComputer(session))] }] }));

    const nav = screen.getByRole("navigation", { name: "Chats" });
    // The words lead the name, so the state is the first thing read out rather than trailing the title.
    expect(within(nav).getByRole("link", { name: new RegExp(`^${words}`) }).textContent).toBe(`${words}: Fixing the sweep`);
    // The tooltip says the same to a pointer, which has no other way of being told.
    expect(screen.getByTitle(words)).toBeTruthy();
  });

  // The three are the theme's own colours rather than raw palette values, so the mark stays legible in both themes.
  // Working is ready's green with a badge, so it differs by shape and not only while the badge pulses.
  it.each([
    ["ready", "text-asst-ok", false],
    ["working", "text-asst-ok", true],
    ["disconnected", "text-asst-faint", false]
  ] as const)(
    "should colour a local chat's mark, badging only a working one, when its session is %s",
    (session: LocalSession, colour: string, working: boolean) => {
      render(shell({ groups: [{ label: "Today", items: [link("b", "Fixing the sweep", onComputer(session))] }] }));

      const mark = screen.getByTitle(/On your computer/);
      expect(mark.classList.contains(colour)).toBe(true);
      expect(mark.querySelector('[data-badge="working"]') !== null).toBe(working);
    }
  );

  // The cloud is only ever there to tell a pod chat from a local one, so a list with nothing but pod chats carries
  // no marks at all: a cloud against every row would distinguish them from nothing.
  it("should mark a chat on the assistant once the person has one on their own computer as well", () => {
    render(
      shell({
        groups: [{ label: "Today", items: [link("a", "Event help", onAssistant("ready")), link("b", "Fixing the sweep", onComputer("ready"))] }]
      })
    );

    const nav = screen.getByRole("navigation", { name: "Chats" });
    expect(within(nav).getByRole("link", { name: /On your assistant/ }).textContent).toBe("On your assistant, ready: Event help");
    expect(within(nav).getByRole("link", { name: /On your computer/ }).textContent).toBe("On your computer, ready: Fixing the sweep");
  });

  // As for the laptop, colour is never the only carrier (WCAG 1.4.1): the state is in the row's name and the tooltip.
  // Starting is a solid amber with no badge, so it never reads as working's badged green.
  it.each([
    ["ready", "On your assistant, ready", "text-asst-ok", false],
    ["working", "On your assistant, working", "text-asst-ok", true],
    ["starting", "On your assistant, starting", "text-asst-warn", false],
    ["disconnected", "On your assistant, not connected", "text-asst-faint", false]
  ] as const)(
    "should name and colour a pod chat's mark, badging only a working one, when its session is %s",
    (session: PodSession, words: string, colour: string, working: boolean) => {
      render(
        shell({ groups: [{ label: "Today", items: [link("a", "Event help", onAssistant(session)), link("b", "Fixing the sweep", onComputer("ready"))] }] })
      );

      const nav = screen.getByRole("navigation", { name: "Chats" });
      expect(within(nav).getByRole("link", { name: new RegExp(`^${words}`) }).textContent).toBe(`${words}: Event help`);
      const mark = screen.getByTitle(words);
      expect(mark.classList.contains(colour)).toBe(true);
      expect(mark.querySelector('[data-badge="working"]') !== null).toBe(working);
    }
  );

  it("should mark no chat when every one of the person's chats runs on their assistant", () => {
    render(shell({ groups: [{ label: "Today", items: [link("a", "Event help"), link("b", "Story draft")] }] }));

    const nav = screen.getByRole("navigation", { name: "Chats" });
    expect(within(nav).getByRole("link", { name: "Event help" }).textContent).toBe("Event help");
    expect(within(nav).queryByTitle(/On your/)).toBeNull();
  });

  it("should still mark a chat on the person's own computer when every one of their chats is one", () => {
    render(
      shell({
        groups: [{ label: "Today", items: [link("a", "Event help", onComputer("ready")), link("b", "Fixing the sweep", onComputer("disconnected"))] }]
      })
    );

    const nav = screen.getByRole("navigation", { name: "Chats" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((row) => row.textContent)
    ).toEqual(["On your computer, ready: Event help", "On your computer, not connected: Fixing the sweep"]);
  });

  it("should keep the workflows menu closed until its plus is pressed", () => {
    render(shell({ welsh: true }));

    const plus = screen.getByRole("button", { name: "Workflows" });
    expect(plus.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu", { name: "Workflows" })).toBeNull();
  });

  it("should offer the Welsh page and Scheduled when the person's assistant has the Welsh plugin ticked", () => {
    render(shell({ welsh: true }));

    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    const menu = screen.getByRole("menu", { name: "Workflows" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("href"))
    ).toEqual(["/assistant/welsh", "/assistant/bulk-scan", "/assistant/scheduled", "/assistant/visual-regression"]);
  });

  it("should offer only Bulk Scan forms, Scheduled and the visual regression tool when the assistant has no plugin behind any other workflow", () => {
    render(shell());
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    expect(
      within(screen.getByRole("menu", { name: "Workflows" }))
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("href"))
    ).toEqual(["/assistant/bulk-scan", "/assistant/scheduled", "/assistant/visual-regression"]);
  });

  it("should offer a new feedback project, and not the list of them, when feedback is on", () => {
    render(shell({ welsh: true, feedback: true }));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    const hrefs = () =>
      within(screen.getByRole("menu", { name: "Workflows" }))
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("href"));
    expect(hrefs()).toEqual(["/assistant/welsh", "/assistant/bulk-scan", "/assistant/scheduled", "/assistant/feedback/new", "/assistant/visual-regression"]);
    expect(screen.getByRole("menuitem", { name: /New feedback project/ }).textContent).toContain("Share a prototype for comments and recorded feedback");
  });

  it("should offer nothing of feedback while it is off", () => {
    render(shell({ welsh: true }));

    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    expect(screen.queryByRole("menuitem", { name: /feedback/i })).toBeNull();
  });

  it("should offer the morning briefing first when the page says it is offered", () => {
    render(shell({ briefing: true, start: vi.fn(), welsh: true }));

    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    expect(
      within(screen.getByRole("menu", { name: "Workflows" }))
        .getAllByRole("menuitem")
        .map((item) => item.querySelector("span")?.textContent)
    ).toEqual(["Morning briefing", "Welsh translations", "Bulk Scan forms", "Scheduled", "Visual regression tool"]);
  });

  it("should not offer the morning briefing when the page does not say it is offered", () => {
    render(shell({ welsh: true, start: vi.fn() }));

    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    expect(screen.queryByRole("menuitem", { name: /Morning briefing/ })).toBeNull();
  });

  it("should not offer the morning briefing when the page gives no way to start a chat", () => {
    render(shell({ briefing: true, welsh: true }));

    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    expect(screen.queryByRole("menuitem", { name: /Morning briefing/ })).toBeNull();
  });

  it("should start a chat running the briefing skill on the default product and open it when the briefing is chosen", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-05T07:45:00Z"));
    const start = vi.fn().mockResolvedValue({ ok: true, id: "new-chat" });
    render(shell({ briefing: true, start }));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Morning briefing/ }));
    });
    vi.useRealTimers();

    expect(start).toHaveBeenCalledWith({ product: "general", title: "Morning briefing, Thursday 5 November", body: "/m365:morning-briefing 2026-11-05" });
    expect(push).toHaveBeenCalledWith("/assistant/new-chat");
    expect(screen.queryByRole("menu", { name: "Workflows" })).toBeNull();
  });

  it("should keep the menu open and say why when the hub refuses to start the briefing", async () => {
    const start = vi.fn().mockResolvedValue({ ok: false, error: "Your assistant needs you to sign in first." });
    render(shell({ briefing: true, start }));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Morning briefing/ }));
    });

    expect(push).not.toHaveBeenCalled();
    expect(within(screen.getByRole("menu", { name: "Workflows" })).getByRole("alert").textContent).toBe("Your assistant needs you to sign in first.");
    expect(screen.getByRole("menuitem", { name: /Morning briefing/ }).hasAttribute("disabled")).toBe(false);
  });

  it("should keep the menu open and say the hub was not reached when starting the briefing rejects", async () => {
    const start = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    render(shell({ briefing: true, start }));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Morning briefing/ }));
    });

    expect(push).not.toHaveBeenCalled();
    expect(within(screen.getByRole("menu", { name: "Workflows" })).getByRole("alert").textContent).toBe(
      "That could not be done. Check your connection and try again."
    );
    expect(screen.getByRole("menuitem", { name: /Morning briefing/ }).hasAttribute("disabled")).toBe(false);
  });

  it.each([
    ["opened a chat", { ok: true, id: "new-chat" }],
    ["was refused", { ok: false, error: "Your assistant needs you to sign in first." }]
  ] satisfies [string, ActionResult<{ id: string }>][])(
    "should neither navigate nor show an error when the menu was dismissed before the briefing start it was waiting on %s",
    async (_, answer) => {
      let settle: (value: ActionResult<{ id: string }>) => void = () => undefined;
      const start = vi.fn(() => new Promise<ActionResult<{ id: string }>>((resolve) => (settle = resolve)));
      render(shell({ briefing: true, start }));
      fireEvent.click(screen.getByRole("button", { name: "Workflows" }));
      fireEvent.click(screen.getByRole("menuitem", { name: /Morning briefing/ }));

      fireEvent.keyDown(document, { key: "Escape" });
      await act(async () => settle(answer));
      fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

      expect(push).not.toHaveBeenCalled();
      expect(within(screen.getByRole("menu", { name: "Workflows" })).queryByRole("alert")).toBeNull();
    }
  );

  it("should neither navigate nor show an error when the menu was dismissed before the briefing start it was waiting on rejected", async () => {
    let fail: (reason: unknown) => void = () => undefined;
    const start = vi.fn(() => new Promise<ActionResult<{ id: string }>>((_, reject) => (fail = reject)));
    render(shell({ briefing: true, start }));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Morning briefing/ }));

    fireEvent.keyDown(document, { key: "Escape" });
    await act(async () => fail(new TypeError("Failed to fetch")));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    expect(push).not.toHaveBeenCalled();
    expect(within(screen.getByRole("menu", { name: "Workflows" })).queryByRole("alert")).toBeNull();
  });

  it("should close the workflows menu and return focus to the plus when Escape is pressed", () => {
    render(shell({ welsh: true }));
    const plus = screen.getByRole("button", { name: "Workflows" });
    fireEvent.click(plus);
    within(screen.getByRole("menu", { name: "Workflows" }))
      .getAllByRole("menuitem")[0]
      ?.focus();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("menu", { name: "Workflows" })).toBeNull();
    expect(document.activeElement).toBe(plus);
  });

  it("should keep the workflows menu open when a key other than Escape is pressed or the menu itself is pressed", () => {
    render(shell({ welsh: true }));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));
    const menu = screen.getByRole("menu", { name: "Workflows" });

    fireEvent.keyDown(document, { key: "ArrowDown" });
    fireEvent.mouseDown(menu);

    expect(screen.getByRole("menu", { name: "Workflows" })).toBeTruthy();
  });

  it("should close the workflows menu when the person clicks outside it", () => {
    render(shell({ welsh: true }));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole("menu", { name: "Workflows" })).toBeNull();
  });

  it("should close the workflows menu when the plus is pressed again", () => {
    render(shell({ welsh: true }));
    const plus = screen.getByRole("button", { name: "Workflows" });
    fireEvent.click(plus);

    fireEvent.click(plus);

    expect(screen.queryByRole("menu", { name: "Workflows" })).toBeNull();
  });

  it("should close the workflows menu when one of its pages is chosen", () => {
    render(shell({ welsh: true }));
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));

    fireEvent.click(screen.getByRole("menuitem", { name: /Welsh translations/ }));

    expect(screen.queryByRole("menu", { name: "Workflows" })).toBeNull();
  });

  it("should say chats will appear when there are none", () => {
    render(shell({ groups: [] }));

    expect(screen.getByText("Your chats appear here.")).toBeTruthy();
  });

  it("should show the viewer's name and initials", () => {
    render(shell());

    expect(screen.getByText("Alice Smith")).toBeTruthy();
    expect(screen.getByText("AS")).toBeTruthy();
  });

  it("should offer settings beside the viewer's name, and the appearance only from there", () => {
    render(shell({ theme: "dark" }));

    expect(screen.queryByRole("radiogroup", { name: "Appearance" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
  });

  it("should warn on the cog when a sign-in the viewer has to act on is missing", () => {
    render(shell({ connections: { route: "own-licence", kinds: ["github"], statuses: [], logins: [], unavailable: null } }));

    expect(screen.getByRole("button", { name: "Settings. GitHub needs you to sign in" })).toBeTruthy();
  });

  // The sidebar is transformed to slide the drawer in and out, which makes it the containing block of anything
  // `fixed` inside it, so the settings have to be rendered outside it or a narrow screen would clip them to the rail.
  it("should render the settings outside the sidebar when they are open", () => {
    render(shell());
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(sidebar().contains(screen.getByRole("dialog"))).toBe(false);
  });

  // Escape closing both would take the cog the settings hand focus back to `inert` with the drawer, dropping focus.
  it("should close only the settings, not the drawer behind them, on Escape when the screen is narrow", () => {
    narrow = true;
    render(shell());
    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    const cog = screen.getByRole("button", { name: "Settings" });
    fireEvent.click(cog);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sidebar().hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(cog);
  });

  it("should take the sidebar out of reach when collapsed and bring it back from the page's toggle", () => {
    render(shell());

    expect(sidebar().hasAttribute("inert")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(sidebar().hasAttribute("inert")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    expect(sidebar().hasAttribute("inert")).toBe(false);
  });

  it("should start collapsed with no flash of the open sidebar when the server says the person collapsed it", () => {
    render(shell({ collapsed: true }));

    expect(sidebar().hasAttribute("inert")).toBe(true);
    expect(screen.getByRole("button", { name: "Open sidebar" })).toBeTruthy();
  });

  it("should remember collapsing and reopening in the cookie when the screen is wide", () => {
    render(shell());

    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(document.cookie).toContain("asst_sidebar=collapsed");

    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    expect(document.cookie).not.toContain("asst_sidebar");
  });

  it("should not remember the drawer being closed when the screen is narrow", () => {
    narrow = true;
    render(shell());
    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));

    expect(document.cookie).not.toContain("asst_sidebar");
  });

  it("should start closed as a drawer and close with Escape or the backdrop when the screen is narrow", () => {
    narrow = true;
    render(shell());

    expect(sidebar().hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    expect(sidebar().hasAttribute("inert")).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(sidebar().hasAttribute("inert")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    fireEvent.click(screen.getByRole("button", { name: "Close sidebar" }));
    expect(sidebar().hasAttribute("inert")).toBe(true);
  });

  it("should close the drawer when another chat opens on a narrow screen", () => {
    narrow = true;
    const { rerender } = render(shell());

    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));
    rerender(shell({ activeId: "a" }));

    expect(sidebar().hasAttribute("inert")).toBe(true);
  });
});

describe("AssistantShell sidebar width", () => {
  function handle(): HTMLElement {
    return screen.getByRole("separator", { name: "Resize sidebar" });
  }

  function missingHandle(): HTMLElement | null {
    return screen.queryByRole("separator", { name: "Resize sidebar", hidden: true });
  }

  function drag(to: number, release = true): void {
    fireEvent.pointerDown(handle());
    fireEvent.pointerMove(window, { clientX: to });
    if (release) {
      fireEvent.pointerUp(window);
    }
  }

  it("should widen the sidebar when the handle is dragged towards the chat", () => {
    viewport(1600);
    render(shell());
    expect(handle().getAttribute("aria-valuenow")).toBe("272");

    drag(400);

    expect(handle().getAttribute("aria-valuenow")).toBe("400");
  });

  it("should narrow the sidebar when the handle is dragged back", () => {
    viewport(1600);
    render(shell());

    drag(260);

    expect(handle().getAttribute("aria-valuenow")).toBe("260");
  });

  it("should remember the width when the drag ends and not while the pointer is still moving", () => {
    viewport(1600);
    render(shell());

    fireEvent.pointerDown(handle());
    fireEvent.pointerMove(window, { clientX: 360 });
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBeNull();

    fireEvent.pointerUp(window);

    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("360");
  });

  it("should give the dragged width back when the window is made small and then large again", () => {
    viewport(1600);
    render(shell());
    drag(460);

    // The window `resize` event is dispatched before the media queries are re-evaluated, so a handler that waits for
    // the screen to count as narrow has already missed it.
    viewport(700);
    fireEvent(window, new Event("resize"));
    viewport(1600);
    fireEvent(window, new Event("resize"));

    expect(handle().getAttribute("aria-valuenow")).toBe("460");
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("460");
  });

  it("should fit a window too small for the dragged width without forgetting it", () => {
    viewport(1600);
    render(shell());
    drag(460);

    viewport(1000);
    fireEvent(window, new Event("resize"));

    expect(handle().getAttribute("aria-valuenow")).toBe("320");
    expect(handle().getAttribute("aria-valuemax")).toBe("320");
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("460");
  });

  it("should follow the window's new size when it changes during a drag", () => {
    viewport(1600);
    render(shell());

    fireEvent.pointerDown(handle());
    fireEvent.pointerMove(window, { clientX: 460 });
    viewport(800);
    fireEvent(window, new Event("resize"));
    fireEvent.pointerMove(window, { clientX: 500 });
    fireEvent.pointerUp(window);

    // 800 less the chat's 360, the document panel covering the page at this width rather than taking a column.
    expect(handle().getAttribute("aria-valuemax")).toBe("440");
    expect(handle().getAttribute("aria-valuenow")).toBe("440");
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("440");
  });

  it("should remember no width at all when the handle is pressed without being moved", () => {
    viewport(1600);
    render(shell());

    fireEvent.pointerDown(handle());
    fireEvent.pointerUp(window);

    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBeNull();
  });

  it("should leave the remembered width alone when the handle is pressed without being moved", () => {
    window.localStorage.setItem(SIDEBAR_KEY, "460");
    viewport(1000);
    render(shell());

    fireEvent.pointerDown(handle());
    fireEvent.pointerUp(window);

    expect(handle().getAttribute("aria-valuenow")).toBe("320");
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("460");
  });

  it("should keep back only the chat's room while the document panel covers the page instead of taking a column", () => {
    viewport(880);
    render(shell());

    expect(handle().getAttribute("aria-valuemax")).toBe("480");
    fireEvent.keyDown(handle(), { key: "End" });

    expect(handle().getAttribute("aria-valuenow")).toBe("480");
  });

  it("should stop following the pointer once the drag has ended", () => {
    viewport(1600);
    render(shell());

    drag(360);
    fireEvent.pointerMove(window, { clientX: 460 });

    expect(handle().getAttribute("aria-valuenow")).toBe("360");
  });

  it("should stop at its narrowest rather than collapse when dragged off the left of the page", () => {
    viewport(1600);
    render(shell());

    drag(-50);

    expect(handle().getAttribute("aria-valuenow")).toBe("240");
    expect(sidebar().hasAttribute("inert")).toBe(false);
  });

  it("should stop at its widest when dragged across the page", () => {
    viewport(1600);
    render(shell());

    drag(1500);

    expect(handle().getAttribute("aria-valuenow")).toBe("480");
    expect(handle().getAttribute("aria-valuemax")).toBe("480");
  });

  it("should keep the chat and a document panel their room when the window is too narrow for the widest sidebar", () => {
    viewport(1000);
    render(shell());

    drag(900);

    // The window, less the chat's narrowest 360 and the document panel's 320.
    expect(handle().getAttribute("aria-valuenow")).toBe("320");
  });

  it("should move the edge with the arrow keys and remember each width", () => {
    viewport(1600);
    render(shell());

    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    expect(handle().getAttribute("aria-valuenow")).toBe("312");
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("312");

    fireEvent.keyDown(handle(), { key: "ArrowLeft" });
    expect(handle().getAttribute("aria-valuenow")).toBe("272");
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("272");
  });

  it("should go to its narrowest with Home and its widest with End", () => {
    viewport(1600);
    render(shell());

    fireEvent.keyDown(handle(), { key: "End" });
    expect(handle().getAttribute("aria-valuenow")).toBe("480");

    fireEvent.keyDown(handle(), { key: "Home" });
    expect(handle().getAttribute("aria-valuenow")).toBe("240");
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("240");
  });

  it("should leave the width alone when a key it does not handle is pressed", () => {
    render(shell());

    fireEvent.keyDown(handle(), { key: "Enter" });

    expect(handle().getAttribute("aria-valuenow")).toBe("272");
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBeNull();
  });

  it("should describe the handle as a vertical separator between its bounds", () => {
    viewport(1600);
    render(shell());

    expect(handle().getAttribute("aria-orientation")).toBe("vertical");
    expect(handle().getAttribute("aria-valuemin")).toBe("240");
    expect(handle().getAttribute("aria-valuemax")).toBe("480");
    expect(handle().tabIndex).toBe(0);
  });

  it("should start at the remembered width when the Assistant is opened again", () => {
    viewport(1600);
    window.localStorage.setItem(SIDEBAR_KEY, "430");

    render(shell());

    expect(handle().getAttribute("aria-valuenow")).toBe("430");
  });

  it("should start at its usual width when the remembered width is not a number", () => {
    window.localStorage.setItem(SIDEBAR_KEY, "as wide as before");

    render(shell());

    expect(handle().getAttribute("aria-valuenow")).toBe("272");
  });

  it("should bring a remembered width back in bounds when the window is smaller than it was", () => {
    viewport(1000);
    window.localStorage.setItem(SIDEBAR_KEY, "470");

    render(shell());

    expect(handle().getAttribute("aria-valuenow")).toBe("320");
  });

  it("should come back to the dragged width when the sidebar is expanded again", () => {
    viewport(1600);
    render(shell());
    drag(380);

    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(missingHandle()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));

    expect(handle().getAttribute("aria-valuenow")).toBe("380");
  });

  it("should give the drawer its own width and no handle when the screen is narrow", () => {
    narrow = true;
    window.localStorage.setItem(SIDEBAR_KEY, "460");
    render(shell());
    fireEvent.click(screen.getByRole("button", { name: "Open sidebar" }));

    expect(missingHandle()).toBeNull();
    // jsdom lays nothing out, so the width the drawer is given is as far as this can be checked.
    expect(sidebar().style.width).toBe("272px");
  });

  it("should hold the document panel back from the chat's room as the sidebar is widened", () => {
    viewport(1600);
    render(
      <AssistantShell now={Date.now()} viewerName="Alice Smith" groups={[]} activeId={null}>
        <ArtefactPanel
          documentId="33333333-3333-4333-8333-333333333333"
          conversationId="22222222-2222-2222-2222-222222222222"
          artefact={{ title: "Story", markdown: "# Original", version: 2, updatedBy: "user" }}
          productLabel="CCD"
          save={async () => ({ ok: true, saved: true, version: 3 })}
          onClose={() => undefined}
          narrow={false}
        />
      </AssistantShell>
    );
    const document = () => screen.getByRole("separator", { name: "Resize document panel" });

    // The window, less the chat's narrowest 360 and the sidebar's width: the three always fit.
    expect(document().getAttribute("aria-valuemax")).toBe("968");

    drag(480);

    expect(document().getAttribute("aria-valuemax")).toBe("760");
  });
});

describe("AssistantMarkdown", () => {
  it("should render headings as real headings when showing a document", () => {
    render(<AssistantMarkdown source={"# Title\n\n## Section\n\n### Detail"} document />);

    expect(screen.getByRole("heading", { level: 3, name: "Title" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "Section" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 5, name: "Detail" })).toBeTruthy();
  });

  it("should render headings as real headings from h2 when showing an answer", () => {
    render(<AssistantMarkdown source={"# Title\n\n## Section\n\n### Detail\n\n#### Deeper"} />);

    expect(screen.getByRole("heading", { level: 2, name: "Title" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Section" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "Detail" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "Deeper" })).toBeTruthy();
  });

  it("should name a code block's language and copy its text when the copy button is pressed", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      const { container } = render(<AssistantMarkdown source={'```json\n{ "a": 1 }\n```'} />);

      expect(screen.getByText("json")).toBeTruthy();
      expect(container.querySelector("code[data-language='json']")?.textContent).toBe('{ "a": 1 }');
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: 'Copy json code: { "a": 1 }' }));
      });

      expect(writeText).toHaveBeenCalledWith('{ "a": 1 }');
      expect(screen.getByRole("status").textContent).toBe("Copied");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("should offer copy on a code block with no language, and say so on screen when copying fails", async () => {
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error("denied");
        })
      }
    });
    try {
      render(<AssistantMarkdown source={"```\nplain\n```"} />);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy code: plain" }));
      });

      expect(screen.getByRole("status").textContent).toBe("Could not copy. Select the text and copy it yourself.");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("should name each Copy button for its own fence, and keep the bar off a printed page, when an answer has several", () => {
    const { container } = render(<AssistantMarkdown source={"```ts\nconst a = 1;\n```\n\n```\n\n  npm run build\n```"} />);

    expect(screen.getByRole("button", { name: "Copy ts code: const a = 1;" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy code: npm run build" })).toBeTruthy();
    expect(container.querySelector("pre")?.previousElementSibling?.className).toContain("print:hidden");
  });

  it("should clear the copied tick after a moment", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => undefined) } });
    try {
      render(<AssistantMarkdown source={"```\nplain\n```"} />);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy code: plain" }));
      });
      expect(screen.getByRole("status").textContent).toBe("Copied");

      act(() => {
        vi.advanceTimersByTime(1500);
      });

      expect(screen.getByRole("status").textContent).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("should open allowed links in a new tab without an opener and leave others as text", () => {
    render(<AssistantMarkdown source="See [the guide](https://example.com/guide) or [this](javascript:alert(1))." />);

    const guide = screen.getByRole("link", { name: "the guide" });
    expect(guide.getAttribute("href")).toBe("https://example.com/guide");
    expect(guide.getAttribute("target")).toBe("_blank");
    expect(guide.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("should leave a message reference as text when the answer has one", () => {
    render(<AssistantMarkdown source="As in #1234 earlier" />);

    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("As in #1234 earlier")).toBeTruthy();
  });

  it("should render code, emphasis and lists when the markdown has them", () => {
    const { container } = render(<AssistantMarkdown source={"Use `gradle` **now** and *soon*\n\n- one\n- two\n\n3. three\n\n```\nblock\n```"} />);

    expect(container.querySelector("code")?.textContent).toBe("gradle");
    expect(container.querySelector("strong")?.textContent).toBe("now");
    expect(container.querySelector("em")?.textContent).toBe("soon");
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelector("ol")?.getAttribute("start")).toBe("3");
    expect(container.querySelector("pre")?.textContent).toBe("block");
  });

  it.each([
    ["an answer", false],
    ["a document", true]
  ])("should render a focusable, scrollable table with aligned column headers when %s has a pipe table", (_what, document) => {
    const { container } = render(
      <AssistantMarkdown source={"| left | centre | right |\n| :--- | :----: | -----: |\n| a | b | c |\n| d |"} document={document} />
    );

    const node = container.querySelector("table")!;
    expect(node.parentElement!.tabIndex).toBe(0);
    expect(node.parentElement!.className).toContain("overflow-x-auto");
    const headers = [...node.querySelectorAll("thead th")];
    expect(headers.map((header) => header.textContent)).toEqual(["left", "centre", "right"]);
    expect(headers.map((header) => header.getAttribute("scope"))).toEqual(["col", "col", "col"]);
    expect(headers.map((header) => header.className.match(/text-(?:left|center|right)/)![0])).toEqual(["text-left", "text-center", "text-right"]);
    // A short row is padded to the header's width, so the cells line up with the alignments by index.
    const rows = [...node.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["a", "b", "c"],
      ["d", "", ""]
    ]);
  });

  it("should render a cell's own markup when a table cell holds a link or bold text", () => {
    const { container } = render(<AssistantMarkdown source={"| a | b |\n| - | - |\n| [docs](https://example.com/docs) | **bold** |"} />);

    expect(screen.getByRole("link", { name: "docs" }).getAttribute("href")).toBe("https://example.com/docs");
    expect(container.querySelector("td strong")!.textContent).toBe("bold");
  });

  it("should keep a code span's own spacing when it sits in a table cell", () => {
    const { container } = render(<AssistantMarkdown source={"| cmd |\n| --- |\n| `git log  --oneline` |"} />);

    const span = container.querySelector("td code")!;
    expect(span.textContent).toBe("git log  --oneline");
    // No stylesheet runs here, so the classes are what carry it: the cell's text collapses its pipe padding, the span does not.
    expect(span.className).toContain("whitespace-pre-wrap");
    expect(container.querySelector("table")!.className).toContain("whitespace-normal");
  });

  it("should keep the author's pipes as text, losing nothing, when a table's delimiter row is missing", () => {
    const { container } = render(<AssistantMarkdown source={"| a | b |\n| c | d |"} />);

    expect(container.querySelector("table")).toBeNull();
    expect(container.textContent).toBe("| a | b |\n| c | d |");
  });

  it("should keep an over-wide row's words in its last cell when a cell holds an unescaped pipe", () => {
    const { container } = render(<AssistantMarkdown source={"| a | b |\n| - | - |\n| one | two | three |"} />);

    // The overflow stays in the last cell as the author wrote it, pipes and all, rather than being truncated away.
    const cells = [...container.querySelectorAll("tbody td")].map((cell) => cell.textContent);
    expect(cells).toEqual(["one", "two | three"]);
  });

  it("should fail loudly rather than render nothing when a block type has no case", async () => {
    vi.doMock("@/messages/markup", async (original) => ({
      ...(await original<typeof import("@/messages/markup")>()),
      parseMarkup: () => [{ type: "footnote" }]
    }));
    vi.resetModules();
    const { AssistantMarkdown: Unguarded } = await import("@/components/assistant/AssistantMarkdown");
    // React re-throws through an error event and logs the render it gave up on; both are the point of the test.
    const swallow = (event: ErrorEvent) => event.preventDefault();
    window.addEventListener("error", swallow);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      expect(() => render(<Unguarded source="anything" />)).toThrow("Markup has no case for the footnote block");
    } finally {
      logged.mockRestore();
      window.removeEventListener("error", swallow);
      vi.doUnmock("@/messages/markup");
      vi.resetModules();
    }
  });
});

describe("AssistantRefresh", () => {
  it.each(["assistant_conversation", "virtual_agent", "agent_skills", "feedback"])("should refresh the page once for a burst of %s events", async (type) => {
    vi.useFakeTimers();
    render(<AssistantRefresh />);

    hubHandlers.get(type)?.({});
    hubHandlers.get(type)?.({});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  /**
   * The activity line is built in the browser from the transcript the conversation already streams, so a turn making
   * hundreds of tool calls costs no page reads at all. Wiring it through a refresh instead would make every one of
   * them a server render.
   */
  it("should never read the page again for a session's transcript, however much activity arrives", async () => {
    vi.useFakeTimers();
    render(<AssistantRefresh />);

    expect(hubHandlers.has("transcript")).toBe(false);
    for (let n = 0; n < 50; n += 1) {
      hubHandlers.get("transcript")?.({ agent_id: "a", last_id: String(n) });
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(refresh).not.toHaveBeenCalled();
  });

  it("should refresh once when a cold chat reports its skills and its conversation together", async () => {
    vi.useFakeTimers();
    render(<AssistantRefresh />);

    hubHandlers.get("agent_skills")?.({});
    hubHandlers.get("assistant_conversation")?.({});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("should refresh again when a later event follows a refresh", async () => {
    vi.useFakeTimers();
    render(<AssistantRefresh />);

    hubHandlers.get("virtual_agent")?.({});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    hubHandlers.get("assistant_conversation")?.({});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("should not refresh after the page has gone when an event was waiting", async () => {
    vi.useFakeTimers();
    const { unmount } = render(<AssistantRefresh />);

    hubHandlers.get("virtual_agent")?.({});
    unmount();
    await vi.advanceTimersByTimeAsync(500);

    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("ProductSelect", () => {
  it("should offer every product and report the one picked", () => {
    const onChange = vi.fn();
    render(<ProductSelect value="general" onChange={onChange} />);

    const select = screen.getByRole("combobox", { name: "Product" }) as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toContain("No Fault Divorce (NFDIV)");
    fireEvent.change(select, { target: { value: "nfdiv" } });

    expect(onChange).toHaveBeenCalledWith("nfdiv");
  });
});

describe("copyLabel", () => {
  it("should cut a long first line short when naming the fence", () => {
    expect(copyLabel(`${"x".repeat(45)}\nmore`, "sh")).toBe(`Copy sh code: ${"x".repeat(40)}…`);
  });

  it("should name only the language when the fence is empty", () => {
    expect(copyLabel("\n  \n", "json")).toBe("Copy json code");
    expect(copyLabel("", null)).toBe("Copy code");
  });
});
