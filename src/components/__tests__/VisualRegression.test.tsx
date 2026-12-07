/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { ConversationLink, SidebarItem, VerificationLink } from "@/assistant/views";
import { AssistantShell, type ConversationActions } from "@/components/assistant/AssistantShell";
import { WorkflowsMenu } from "@/components/assistant/WorkflowsMenu";
import { VerificationList } from "@/components/visual-regression/VerificationList";
import { type VerificationActions, VerificationPage } from "@/components/visual-regression/VerificationPage";
import { VerificationWizard } from "@/components/visual-regression/VerificationWizard";
import type { VerificationSummary, VerificationView } from "@/visual-regression/store";
import { conversationActions, ok } from "./assistant-actions";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push }),
  usePathname: () => "/assistant/visual-regression",
  useSearchParams: () => new URLSearchParams(window.location.search)
}));

vi.mock("@/components/live/HubStream", () => ({
  useHubEvent: () => undefined,
  useEndSession: () => () => undefined
}));

const OWNER = { oid: "o1", name: "Olive Owner", email: null };

function view(overrides: Partial<VerificationView> = {}): VerificationView {
  return {
    id: "v1",
    name: "CaTH release 4",
    owner: OWNER,
    access: "owner",
    referenceUrl: "https://pip-frontend.test.platform.hmcts.net",
    targetUrl: "https://cath.aat.platform.hmcts.net",
    scope: "all",
    scopeValue: null,
    signInOrigins: [],
    retentionDays: 30,
    archivedAt: null,
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    members: [],
    ...overrides
  };
}

function summary(overrides: Partial<VerificationSummary> = {}): VerificationSummary {
  return {
    id: "v1",
    name: "CaTH release 4",
    owner: OWNER,
    access: "owner",
    referenceUrl: "https://pip-frontend.test.platform.hmcts.net",
    targetUrl: "https://cath.aat.platform.hmcts.net",
    scope: "all",
    scopeValue: null,
    archivedAt: null,
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    ...overrides
  };
}

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ people: [] }))
  );
});

afterEach(() => {
  cleanup();
  refresh.mockReset();
  push.mockReset();
  vi.unstubAllGlobals();
});

describe("the tool's landing page", () => {
  it("should be headed Visual regression tool, with its subheading and the way to start a verification", () => {
    render(<VerificationList verifications={[]} archived={false} />);

    expect(screen.getByRole("heading", { level: 1, name: "Visual regression tool" })).toBeTruthy();
    expect(screen.getByText("Start a new visual regression verification or find an existing one")).toBeTruthy();
    const starts = screen.getAllByRole("link", { name: "Start a new verification" });
    expect(starts.map((link) => link.getAttribute("href"))).toEqual(["/assistant/visual-regression/new", "/assistant/visual-regression/new"]);
    expect(screen.getByText("You have no verifications yet.")).toBeTruthy();
  });

  it("should list the viewer's verifications with what each compares and checks, and whose it is", () => {
    render(
      <VerificationList
        verifications={[
          summary(),
          summary({
            id: "v2",
            name: "Lists only",
            access: "member",
            owner: { oid: "o2", name: "Sam Smith", email: null },
            scope: "list-type",
            scopeValue: "CIVIL_DAILY_CAUSE_LIST"
          })
        ]}
        archived={false}
      />
    );

    const rows = within(screen.getByRole("table", { name: "Your verifications" }))
      .getAllByRole("row")
      .slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("CaTH release 4yourscath.aat.platform.hmcts.net against pip-frontend.test.platform.hmcts.netEverything"),
      expect.stringContaining("Lists onlySam Smith'scath.aat.platform.hmcts.net against pip-frontend.test.platform.hmcts.netList type: CIVIL_DAILY_CAUSE_LIST")
    ]);
    expect(
      within(rows[0] as HTMLElement)
        .getByRole("link", { name: "CaTH release 4" })
        .getAttribute("href")
    ).toBe("/assistant/visual-regression/v1");
  });

  it("should offer to show the archived ones, and to hide them again once shown", () => {
    const { rerender } = render(<VerificationList verifications={[]} archived={false} />);
    expect(screen.getByRole("link", { name: "Show archived verifications" }).getAttribute("href")).toBe("/assistant/visual-regression?archived=1");

    rerender(<VerificationList verifications={[summary({ archivedAt: "2026-12-02T09:00:00.000Z" })]} archived />);
    expect(screen.getByRole("link", { name: "Hide archived verifications" }).getAttribute("href")).toBe("/assistant/visual-regression");
    expect(screen.getByText("archived")).toBeTruthy();
  });
});

describe("the new verification wizard", () => {
  let create: Mock;

  beforeEach(() => {
    create = vi.fn().mockResolvedValue({ ok: true, verification: view() });
  });

  function heading(): string {
    return screen.getByRole("heading", { level: 2 }).textContent ?? "";
  }

  async function click(name: string): Promise<void> {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  }

  function services(): void {
    fireEvent.change(screen.getByLabelText("Address of the reference service"), { target: { value: "https://pip-frontend.test.platform.hmcts.net" } });
    fireEvent.change(screen.getByLabelText("Address of the new service"), { target: { value: "https://cath.aat.platform.hmcts.net" } });
  }

  it("should refuse to go on without a name", async () => {
    render(<VerificationWizard actions={{ create }} viewerOid="viewer" />);

    await click("Next");

    expect(heading()).toBe("Step 1 of 3: Verification");
    expect(screen.getByRole("alert").textContent).toBe("Give the verification a name");
  });

  it("should refuse a narrowed scope with a value a check would not take", async () => {
    render(<VerificationWizard actions={{ create }} viewerOid="viewer" />);
    fireEvent.change(screen.getByLabelText("Verification name"), { target: { value: "Ticket 743" } });
    services();
    fireEvent.click(screen.getByLabelText("One ticket's pages"));
    fireEvent.change(screen.getByLabelText("Ticket"), { target: { value: "VIBE-743" } });

    await click("Next");

    expect(heading()).toBe("Step 1 of 3: Verification");
    expect(screen.getByRole("alert").textContent).toMatch(/^Ticket is not in the shape a check takes/);
  });

  it("should refuse an address the server would not take, before going on", async () => {
    render(<VerificationWizard actions={{ create }} viewerOid="viewer" />);
    fireEvent.change(screen.getByLabelText("Verification name"), { target: { value: "Release 4" } });
    services();
    fireEvent.change(screen.getByLabelText("Address of the new service"), { target: { value: "https://user:pass@cath.example.com" } });

    await click("Next");

    expect(heading()).toBe("Step 1 of 3: Verification");
    expect(screen.getByRole("alert").textContent).toMatch(/^Enter the new service's address/);
  });

  it("should create the verification from all three steps and link to it", async () => {
    render(<VerificationWizard actions={{ create }} viewerOid="viewer" />);
    fireEvent.change(screen.getByLabelText("Verification name"), { target: { value: "  CaTH release 4 " } });
    services();
    fireEvent.click(screen.getByLabelText("One list type"));
    fireEvent.change(screen.getByLabelText("List type"), { target: { value: "CIVIL_DAILY_CAUSE_LIST" } });
    fireEvent.change(screen.getByLabelText("Sign-in services (optional)"), {
      target: { value: " https://idam-web-public.aat.platform.hmcts.net \n\nhttps://hmcts-access.aat.platform.hmcts.net" }
    });
    await click("Next");
    expect(heading()).toBe("Step 2 of 3: People and settings");
    fireEvent.change(screen.getByLabelText("Keep runs for (days)"), { target: { value: "14" } });
    await click("Next");
    expect(heading()).toBe("Step 3 of 3: Check and create");
    expect(screen.getByText("https://cath.aat.platform.hmcts.net")).toBeTruthy();
    expect(screen.getByText("List type: CIVIL_DAILY_CAUSE_LIST")).toBeTruthy();
    expect(screen.getByText("https://idam-web-public.aat.platform.hmcts.net, https://hmcts-access.aat.platform.hmcts.net")).toBeTruthy();

    await click("Create verification");

    expect(create).toHaveBeenCalledWith({
      name: "CaTH release 4",
      reference_url: "https://pip-frontend.test.platform.hmcts.net",
      target_url: "https://cath.aat.platform.hmcts.net",
      scope: "list-type",
      scope_value: "CIVIL_DAILY_CAUSE_LIST",
      sign_in_origins: ["https://idam-web-public.aat.platform.hmcts.net", "https://hmcts-access.aat.platform.hmcts.net"],
      member_oids: [],
      retention_days: 14
    });
    expect(heading()).toBe("Verification started");
    expect(screen.getByRole("link", { name: "Go to verification" }).getAttribute("href")).toBe("/assistant/visual-regression/v1");
  });

  it("should not go on with a sign-in service that is not an https address without a path", async () => {
    render(<VerificationWizard actions={{ create }} viewerOid="viewer" />);
    fireEvent.change(screen.getByLabelText("Verification name"), { target: { value: "CaTH release 4" } });
    services();
    fireEvent.change(screen.getByLabelText("Sign-in services (optional)"), { target: { value: "https://idam-web-public.aat.platform.hmcts.net/login" } });

    await click("Next");

    expect(heading()).toBe("Step 1 of 3: Verification");
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter each sign-in service as an address starting https:// with no path, not https://idam-web-public.aat.platform.hmcts.net/login"
    );
  });

  it("should keep every answer and say why when the create is refused", async () => {
    create.mockResolvedValue({ ok: false, error: "someone named has not used the hub yet, so cannot be added" });
    render(<VerificationWizard actions={{ create }} viewerOid="viewer" />);
    fireEvent.change(screen.getByLabelText("Verification name"), { target: { value: "CaTH release 4" } });
    services();
    await click("Next");
    await click("Next");

    await click("Create verification");

    expect(heading()).toBe("Step 3 of 3: Check and create");
    expect(screen.getByRole("alert").textContent).toBe("someone named has not used the hub yet, so cannot be added");
  });
});

describe("a verification's page", () => {
  function actions(): { [K in keyof VerificationActions]: VerificationActions[K] & Mock } {
    return {
      setMembers: vi.fn().mockResolvedValue({ ok: true, members: [] }),
      updateSettings: vi.fn().mockResolvedValue({ ok: true, verification: view() }),
      archive: vi.fn().mockResolvedValue({ ok: true }),
      saveSetup: vi.fn(),
      discardDraft: vi.fn(),
      draftSetup: vi.fn(),
      setSecret: vi.fn(),
      setVaultSecret: vi.fn(),
      clearSecret: vi.fn(),
      startRun: vi.fn(),
      cancelRun: vi.fn()
    };
  }

  function tabs(): string[] {
    return within(screen.getByRole("navigation", { name: "Verification sections" }))
      .getAllByRole("link")
      .map((link) => link.textContent ?? "");
  }

  it("should show the owner every tab and a member all but the settings", () => {
    const { rerender } = render(<VerificationPage verification={view()} tab="overview" actions={actions()} />);
    expect(tabs()).toEqual(["Overview", "Set-up", "Runs", "People", "Settings"]);

    rerender(<VerificationPage verification={view({ access: "member" })} tab="overview" actions={actions()} />);
    expect(tabs()).toEqual(["Overview", "Set-up", "Runs", "People"]);
  });

  it("should say which two services it compares and how much of them", () => {
    render(<VerificationPage verification={view()} tab="overview" actions={actions()} />);

    expect(screen.getByText("https://pip-frontend.test.platform.hmcts.net")).toBeTruthy();
    expect(screen.getByText("https://cath.aat.platform.hmcts.net")).toBeTruthy();
    expect(screen.getByText("Everything")).toBeTruthy();
  });

  it("should say there are no runs yet, and start none before a set-up is saved", () => {
    render(<VerificationPage verification={view()} tab="runs" data={{ runs: [], hasSetup: false }} actions={actions()} />);

    expect(screen.getByText("No runs yet.")).toBeTruthy();
    expect(screen.getByText("Save a set-up before the first run.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Record a baseline" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("should let the owner change the team, and only show it to a member", () => {
    const { rerender } = render(<VerificationPage verification={view()} tab="people" actions={actions()} />);
    expect(screen.getByRole("button", { name: "Save team" })).toBeTruthy();

    rerender(<VerificationPage verification={view({ access: "member" })} tab="people" actions={actions()} />);
    expect(screen.queryByRole("button", { name: "Save team" })).toBeNull();
    expect(screen.getByText("Olive Owner")).toBeTruthy();
  });

  it("should save the settings whole, both addresses included", async () => {
    const mocked = actions();
    render(<VerificationPage verification={view({ signInOrigins: ["https://idam-web-public.aat.platform.hmcts.net"] })} tab="settings" actions={mocked} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "CaTH release 5" } });
    fireEvent.click(screen.getByLabelText("One journey"));
    fireEvent.change(screen.getByLabelText("Journey"), { target: { value: "subscription-basket" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    });

    expect(mocked.updateSettings).toHaveBeenCalledWith({
      verificationId: "v1",
      settings: {
        name: "CaTH release 5",
        reference_url: "https://pip-frontend.test.platform.hmcts.net",
        target_url: "https://cath.aat.platform.hmcts.net",
        scope: "journey",
        scope_value: "subscription-basket",
        sign_in_origins: ["https://idam-web-public.aat.platform.hmcts.net"],
        retention_days: 30
      }
    });
    expect(screen.getByRole("status").textContent).toBe("Settings saved.");
    expect(refresh).toHaveBeenCalled();
  });

  it("should archive it once confirmed and go back to the tool's list", async () => {
    const mocked = actions();
    render(<VerificationPage verification={view()} tab="settings" actions={mocked} />);

    fireEvent.click(screen.getByRole("button", { name: "Archive verification" }));
    const dialog = screen.getByRole("alertdialog", { name: "Archive CaTH release 4?" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Archive" }));
    });

    expect(mocked.archive).toHaveBeenCalledWith({ verificationId: "v1" });
    expect(push).toHaveBeenCalledWith("/assistant/visual-regression");
  });

  it("should say an archived verification is archived and offer no way to archive it again", () => {
    render(<VerificationPage verification={view({ archivedAt: "2026-12-02T09:00:00.000Z" })} tab="settings" actions={actions()} />);

    expect(screen.getByRole("note").textContent).toBe("This verification is archived, and will be deleted soon.");
    expect(screen.queryByRole("button", { name: "Archive verification" })).toBeNull();
  });
});

describe("the workflows menu", () => {
  function items(): string[] {
    fireEvent.click(screen.getByRole("button", { name: "Workflows" }));
    return within(screen.getByRole("menu", { name: "Workflows" }))
      .getAllByRole("menuitem")
      .map((item) => item.querySelector("span")?.textContent ?? "");
  }

  it("should offer the visual regression tool, opening on its list", () => {
    render(<WorkflowsMenu />);

    expect(items()).toContain("Visual regression tool");
    expect(screen.getByRole("menuitem", { name: /Visual regression tool/ }).getAttribute("href")).toBe("/assistant/visual-regression");
  });
});

describe("a verification's sidebar row", () => {
  function verification(overrides: Partial<VerificationLink> = {}): VerificationLink {
    return {
      kind: "verification",
      id: "v1",
      title: "CaTH release 4",
      lastActiveAt: "2026-12-01T09:00:00.000Z",
      pinnedAt: null,
      marked: true,
      archivable: false,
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
      lastActiveAt: "2026-12-01T09:00:00.000Z",
      pinnedAt: null,
      mark: { where: "assistant", session: "ready" }
    };
  }

  function shell(items: SidebarItem[], props: { actions?: ConversationActions; activeId?: string | null } = {}) {
    return (
      <AssistantShell now={Date.now()} viewerName="Alice Smith" groups={[{ label: "Today", items }]} activeId={null} actions={conversationActions()} {...props}>
        <p>page</p>
      </AssistantShell>
    );
  }

  function menuItems(): string[] {
    fireEvent.click(screen.getByRole("button", { name: "Options for CaTH release 4" }));
    return within(screen.getByRole("menu", { name: "Options for CaTH release 4" }))
      .getAllByRole("menuitem")
      .map((item) => item.textContent ?? "");
  }

  it("should link to the verification's page with its icon when the list holds another kind", () => {
    render(shell([chat(), verification()]));

    const link = within(screen.getByRole("navigation", { name: "Chats" })).getByRole("link", { name: /^Visual regression verification:\s*CaTH release 4$/ });
    expect(link.getAttribute("href")).toBe("/assistant/visual-regression/v1");
  });

  it("should offer pin and copy to a member, and archive to its owner too", () => {
    const { unmount } = render(shell([verification()]));
    expect(menuItems()).toEqual(["Pin", "Copy link"]);
    unmount();

    render(shell([verification({ archivable: true })]));
    expect(menuItems()).toEqual(["Pin", "Copy link", "Archive verification"]);
  });

  it("should pin it for the viewer when Pin is chosen", async () => {
    const pinVerification = ok();
    render(shell([verification()], { actions: conversationActions({ pinVerification }) }));

    menuItems();
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    });

    expect(pinVerification).toHaveBeenCalledWith({ verificationId: "v1", pinned: true });
  });

  it("should archive it once confirmed, and leave its page for the tool's list when it is the one open", async () => {
    const archiveVerification = ok();
    render(shell([verification({ archivable: true })], { actions: conversationActions({ archiveVerification }), activeId: "v1" }));

    menuItems();
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive verification" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    });

    expect(archiveVerification).toHaveBeenCalledWith({ verificationId: "v1" });
    expect(push).toHaveBeenCalledWith("/assistant/visual-regression");
  });

  it("should copy the verification's address", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(shell([verification()]));

    menuItems();
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
    });

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/assistant/visual-regression/v1`);
    expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain("Link copied. Only the verification's team can open it.");
  });
});
