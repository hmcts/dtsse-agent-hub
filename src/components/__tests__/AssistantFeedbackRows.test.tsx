/**
 * @vitest-environment jsdom
 */

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationLink, FeedbackProjectLink, FormLink, SidebarItem } from "@/assistant/views";
import { AssistantShell, type ConversationActions } from "@/components/assistant/AssistantShell";
import { conversationActions as actions, ok } from "./assistant-actions";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push }),
  usePathname: () => "/assistant",
  useSearchParams: () => new URLSearchParams(window.location.search)
}));

vi.mock("@/components/live/HubStream", () => ({
  useHubEvent: () => undefined,
  useEndSession: () => () => undefined
}));

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })
  });
});

afterEach(() => {
  cleanup();
  refresh.mockReset();
  push.mockReset();
  vi.unstubAllGlobals();
});

function project(overrides: Partial<FeedbackProjectLink> = {}): FeedbackProjectLink {
  return {
    kind: "feedback",
    id: "p1",
    title: "Claim journey",
    lastActiveAt: "2026-10-21T09:00:00.000Z",
    pinnedAt: null,
    marked: true,
    unread: 0,
    archivable: false,
    links: [{ label: "Alpha", token: "tokenA" }],
    ...overrides
  };
}

function chat(): ConversationLink {
  return {
    kind: "cloud",
    id: "c1",
    title: "Event help",
    product: "ccd",
    productLabel: "CCD",
    lastActiveAt: "2026-10-21T09:00:00.000Z",
    pinnedAt: null,
    mark: { where: "assistant", session: "ready" }
  };
}

function form(overrides: Partial<FormLink> = {}): FormLink {
  return {
    kind: "form",
    id: "f1",
    title: "T210 claim form",
    lastActiveAt: "2026-10-21T09:00:00.000Z",
    pinnedAt: null,
    marked: true,
    signedOff: false,
    ...overrides
  };
}

function shell(items: SidebarItem[], props: { actions?: ConversationActions; activeId?: string | null; mentions?: number | null } = {}) {
  return (
    <AssistantShell now={Date.now()} viewerName="Alice Smith" groups={[{ label: "Today", items }]} activeId={null} actions={actions()} {...props}>
      <p>page</p>
    </AssistantShell>
  );
}

function nav(): HTMLElement {
  return screen.getByRole("navigation", { name: "Chats" });
}

function openMenu(): void {
  fireEvent.click(screen.getByRole("button", { name: "Options for Claim journey" }));
}

describe("a feedback project's row", () => {
  it("should link to the project's page with the feedback icon when the list holds another kind", () => {
    render(shell([chat(), project()]));

    const link = within(nav()).getByRole("link", { name: /^Feedback project:\s*Claim journey$/ });
    expect(link.getAttribute("href")).toBe("/assistant/feedback/p1");
    expect(link.querySelector("svg")).not.toBeNull();
  });

  it("should carry no icon when the list holds feedback projects alone", () => {
    render(shell([project({ marked: false })]));

    const link = within(nav()).getByRole("link", { name: "Claim journey" });
    expect(link.querySelector("svg")).toBeNull();
  });

  it("should be the current page when its project is the one open", () => {
    render(shell([project()], { activeId: "p1" }));

    expect(
      within(nav())
        .getByRole("link", { name: /Claim journey/ })
        .getAttribute("aria-current")
    ).toBe("page");
  });

  it("should show how many new comments and recordings it has, in words for a screen reader", () => {
    render(shell([project({ marked: false, unread: 3 })]));

    const link = within(nav()).getByRole("link", { name: /Claim journey/ });
    expect(link.textContent).toBe("Claim journey3, 3 new");
  });

  it("should cap the count at 99+ when more than 99 are new", () => {
    render(shell([project({ marked: false, unread: 140 })]));

    expect(within(nav()).getByRole("link", { name: /Claim journey/ }).textContent).toBe("Claim journey99+, 99+ new");
  });

  it("should show no count when nothing is new", () => {
    render(shell([project({ marked: false })]));

    expect(within(nav()).getByRole("link", { name: /Claim journey/ }).textContent).toBe("Claim journey");
  });
});

describe("a feedback project's menu", () => {
  it("should offer pin and copy but not archive when the viewer is on the team but not its owner", () => {
    render(shell([project()]));

    openMenu();

    const items = within(screen.getByRole("menu", { name: "Options for Claim journey" }))
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual(["Pin", "Copy share link"]);
  });

  it("should offer archive when the viewer owns it, and no copy when it has no live link", () => {
    render(shell([project({ archivable: true, links: [] })]));

    openMenu();

    const items = within(screen.getByRole("menu", { name: "Options for Claim journey" }))
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual(["Pin", "Share project…", "Archive project"]);
  });

  it("should pin it for the viewer when Pin is chosen, and offer Unpin once it is pinned", async () => {
    const pinFeedback = ok();
    const { rerender } = render(shell([project()], { actions: actions({ pinFeedback }) }));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Pin" })));
    expect(pinFeedback).toHaveBeenCalledWith({ projectId: "p1", pinned: true });

    rerender(shell([project({ pinnedAt: "2026-10-21T10:00:00.000Z" })], { actions: actions({ pinFeedback }) }));
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Unpin" })).toBeTruthy();
  });

  it("should copy the review address of its one link and say that it did", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(shell([project()]));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Copy share link" })));

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/review/tokenA`);
    expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain("Share link copied.");
  });

  it("should list the links by label and copy the one chosen when it has several", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(
      shell([
        project({
          links: [
            { label: "Alpha", token: "tokenA" },
            { label: "Beta", token: "tokenB" }
          ]
        })
      ])
    );

    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy share link" }));
    await act(async () => fireEvent.click(within(screen.getByRole("menu", { name: "Copy share link" })).getByRole("menuitem", { name: "Beta" })));

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/review/tokenB`);
  });

  it("should say the link could not be copied when the clipboard refuses", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } });
    render(shell([project()]));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Copy share link" })));

    expect(screen.getByRole("alert").textContent).toContain("could not be copied");
  });

  it("should archive it only once the owner confirms", async () => {
    const archiveFeedback = ok();
    render(shell([project({ archivable: true })], { actions: actions({ archiveFeedback }) }));

    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive project" }));
    expect(archiveFeedback).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Archive" })));

    expect(archiveFeedback).toHaveBeenCalledWith({ projectId: "p1" });
    expect(push).not.toHaveBeenCalled();
  });

  it("should leave the project's page for the list when the open project is archived", async () => {
    render(shell([project({ archivable: true })], { activeId: "p1" }));

    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive project" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Archive" })));

    expect(push).toHaveBeenCalledWith("/assistant/feedback");
  });

  it("should show the refusal under the row when archiving is refused", async () => {
    const archiveFeedback = vi.fn(async () => ({ ok: false as const, error: "only the project's owner can change it" }));
    render(shell([project({ archivable: true })], { actions: actions({ archiveFeedback }) }));

    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive project" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Archive" })));

    expect(screen.getByRole("alert").textContent).toBe("only the project's owner can change it");
  });

  it("should offer Share project only to the owner", () => {
    const { unmount } = render(shell([project({ archivable: false })]));
    openMenu();
    expect(screen.queryByRole("menuitem", { name: "Share project…" })).toBeNull();
    unmount();

    render(shell([project({ archivable: true })]));
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Share project…" })).toBeTruthy();
  });

  it("should list the owner and the team in the share dialog", async () => {
    const feedbackTeam = vi.fn(async () => ({
      ok: true as const,
      owner: { oid: "o1", name: "Olive Owner", email: null },
      members: [{ oid: "m1", name: "Mo Member", email: null }]
    }));
    render(shell([project({ archivable: true })], { actions: actions({ feedbackTeam }) }));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));

    expect(feedbackTeam).toHaveBeenCalledWith({ projectId: "p1" });
    const dialog = screen.getByRole("dialog", { name: "Share Claim journey" });
    expect(within(dialog).getByText("Owner: Olive Owner")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Remove Mo Member" })).toBeTruthy();
    expect(within(dialog).queryByRole("list", { name: "Team" })).toBeNull();
  });

  it("should render the share dialog inside the element the theme's colours are declared on", async () => {
    const root = document.createElement("div");
    root.className = "asst-theme";
    document.body.append(root);
    render(shell([project({ archivable: true })]), { container: root });

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));

    const dialog = screen.getByRole("dialog", { name: "Share Claim journey" });
    expect(root.contains(dialog)).toBe(true);
    expect(screen.getByRole("complementary", { name: "Conversations" }).contains(dialog)).toBe(false);
  });

  it("should save the team's oids through setMembers from the share dialog", async () => {
    const setFeedbackMembers = vi.fn(async () => ({ ok: true as const, members: [] }));
    const feedbackTeam = vi.fn(async () => ({
      ok: true as const,
      owner: { oid: "o1", name: "Olive Owner", email: null },
      members: [{ oid: "m1", name: "Mo Member", email: null }]
    }));
    render(shell([project({ archivable: true })], { actions: actions({ feedbackTeam, setFeedbackMembers }) }));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));
    fireEvent.click(screen.getByRole("button", { name: "Remove Mo Member" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save team" })));

    expect(setFeedbackMembers).toHaveBeenCalledWith({ projectId: "p1", memberOids: [] });
    expect(screen.getByText("The team is saved.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save team" }).hasAttribute("disabled")).toBe(true);
    expect(refresh).toHaveBeenCalled();
  });

  it("should say why the team could not be read in the share dialog", async () => {
    const feedbackTeam = vi.fn(async () => ({ ok: false as const, error: "that project does not exist" }));
    render(shell([project({ archivable: true })], { actions: actions({ feedbackTeam }) }));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));

    expect(screen.getByRole("alert").textContent).toBe("that project does not exist");
  });

  it("should copy the project's page link from the share dialog", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(shell([project({ archivable: true })]));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy project link" })));

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/assistant/feedback/p1`);
    expect(screen.getByText("Project link copied.")).toBeTruthy();
  });

  it("should say so when the project link cannot be copied", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) } });
    render(shell([project({ archivable: true })]));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy project link" })));

    expect(screen.getByText(/could not be copied/)).toBeTruthy();
  });

  it("should keep Tab inside the share dialog", async () => {
    const user = userEvent.setup();
    render(shell([project({ archivable: true })]));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));
    const dialog = screen.getByRole("dialog", { name: "Share Claim journey" });
    for (let press = 0; press < 8; press += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it("should close the share dialog on Close and on Escape", async () => {
    render(shell([project({ archivable: true })]));

    openMenu();
    screen.getByRole("menuitem", { name: "Share project…" }).focus();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Options for Claim journey" }));

    openMenu();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Share project…" })));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a Bulk Scan form's row", () => {
  it("should link to the form's editor with the form icon and its name when the list holds another kind", () => {
    render(shell([form()]));

    const link = within(nav()).getByRole("link", { name: /^Bulk Scan form:\s*T210 claim form$/ });
    expect(link.getAttribute("href")).toBe("/assistant/bulk-scan/f1");
    expect(link.querySelector("svg")).not.toBeNull();
  });

  it("should carry no icon when the list holds forms alone", () => {
    render(shell([form({ marked: false })]));

    expect(within(nav()).getByRole("link", { name: "T210 claim form" }).querySelector("svg")).toBeNull();
  });

  it("should say the latest version is signed off in words when it is", () => {
    render(shell([form({ signedOff: true })]));

    expect(within(nav()).getByRole("link", { name: /T210 claim form, signed off$/ })).toBeTruthy();
  });

  it("should say nothing of sign-off when the latest version is not signed off", () => {
    render(shell([form()]));

    expect(within(nav()).getByRole("link", { name: /^Bulk Scan form:\s*T210 claim form$/ }).textContent).not.toContain("signed off");
  });

  it("should be the current page when its editor is the one open", () => {
    render(shell([form()], { activeId: "f1" }));

    expect(
      within(nav())
        .getByRole("link", { name: /T210 claim form/ })
        .getAttribute("aria-current")
    ).toBe("page");
  });

  it("should offer Pin, Rename and Delete form, and no Share or Fork, in the form's options menu", async () => {
    const user = userEvent.setup();
    render(shell([form()]));

    await user.click(within(nav()).getByRole("button", { name: "Options for T210 claim form" }));

    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Pin", "Rename", "Delete form"]);
  });

  it("should pin, rename and delete the form by its id from the options menu, refreshing the list after the first two", async () => {
    const user = userEvent.setup();
    const set = actions();
    render(shell([form({ pinnedAt: "2026-10-21T10:00:00.000Z" })], { actions: set }));
    const open = () => user.click(within(nav()).getByRole("button", { name: "Options for T210 claim form" }));

    await open();
    await user.click(screen.getByRole("menuitem", { name: "Unpin" }));
    await open();
    await user.click(screen.getByRole("menuitem", { name: "Rename" }));
    const box = screen.getByRole("textbox", { name: "Form name" });
    await user.clear(box);
    await user.type(box, "Probate intake{Enter}");
    await open();
    await user.click(screen.getByRole("menuitem", { name: "Delete form" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(set.pinForm).toHaveBeenCalledWith({ formId: "f1", pinned: false });
    expect(set.renameForm).toHaveBeenCalledWith({ formId: "f1", name: "Probate intake" });
    expect(set.removeForm).toHaveBeenCalledWith({ formId: "f1" });
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("should be reachable and openable by keyboard when tabbing through the list", async () => {
    const user = userEvent.setup();
    render(shell([form()]));

    const link = within(nav()).getByRole("link", { name: /T210 claim form/ });
    for (let presses = 0; presses < 20 && document.activeElement !== link; presses++) {
      await user.tab();
    }

    expect(document.activeElement).toBe(link);
  });
});

describe("AssistantShell's Mentions", () => {
  it("should not offer Mentions while prototype feedback is off", () => {
    render(shell([]));

    expect(screen.queryByRole("link", { name: /Mentions/ })).toBeNull();
  });

  it("should show Mentions below the search, counting the unseen ones for a screen reader too, when one is new", () => {
    render(shell([], { mentions: 3 }));

    const link = screen.getByRole("link", { name: /Mentions/ });
    expect(link.getAttribute("href")).toBe("/assistant/feedback/mentions");
    expect(link.textContent).toContain(", 3 new");
    expect(link.getAttribute("aria-current")).toBeNull();
    const search = screen.getByRole("combobox", { name: "Search" });
    expect(search.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("should leave Mentions out of the sidebar and offer it in the plus when every mention has been seen", () => {
    render(shell([], { mentions: 0 }));

    expect(screen.queryByRole("link", { name: /Mentions/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));
    const item = within(screen.getByRole("menu", { name: "Workflows" })).getByRole("menuitem", { name: /Mentions/ });
    expect(item.getAttribute("href")).toBe("/assistant/feedback/mentions");
  });

  it("should not offer Mentions in the plus when nobody has mentioned the viewer", () => {
    render(shell([]));

    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));
    expect(within(screen.getByRole("menu", { name: "Workflows" })).queryByRole("menuitem", { name: /Mentions/ })).toBeNull();
  });

  it("should show no count when every mention has been seen, and mark the row open on its page", () => {
    render(shell([], { mentions: 0, activeId: "/assistant/feedback/mentions" }));

    const link = screen.getByRole("link", { name: "Mentions" });
    expect(link.textContent).not.toContain("new");
    expect(link.getAttribute("aria-current")).toBe("page");
  });
});
