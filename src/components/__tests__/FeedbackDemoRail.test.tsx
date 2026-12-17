/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoRail, RailSwitch } from "@/components/feedback/DemoRail";
import { DemoScriptPage } from "@/components/feedback/DemoScript";
import type { ScenarioDemo } from "@/feedback/scenario-demo";

afterEach(cleanup);

const DEMO: ScenarioDemo = {
  goLive: ["Sign in before you share your screen", "Have the start page in front"],
  opening: "I am going to show how a landlord builds a **rent statement**.",
  sections: [
    {
      title: "Walkthrough",
      steps: [
        {
          say: "The only thing we ask here is a start date.",
          do: "Enter **1 9 2026** and choose Save and continue",
          images: [{ name: "s01-start.png", caption: "Start date filled in" }]
        },
        { say: "And this is the statement it has built.", check: "Check it says £2,800.00 before moving on" }
      ]
    },
    { title: "Only if asked", steps: [{ do: "Open the weekly claim", images: [{ name: "s03-weekly.png" }] }] }
  ]
};

function rail(overrides: Partial<Parameters<typeof DemoRail>[0]> = {}) {
  const props = {
    title: "A landlord builds a rent statement",
    demo: DEMO,
    imageSrc: (name: string) => `/pictures/${name}`,
    onView: vi.fn(),
    onClose: vi.fn(),
    ...overrides
  };
  render(<DemoRail {...props} />);
  return props;
}

describe("DemoRail", () => {
  it("should be a landmark named by its heading, with the scenario's title", () => {
    rail();

    const aside = screen.getByRole("complementary", { name: "Demo script" });
    expect(within(aside).getByText("A landlord builds a rent statement")).toBeTruthy();
  });

  it("should keep the checks before going live folded away until opened", () => {
    rail();

    const details = screen.getByText("Before you go live").closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(
      within(details)
        .getAllByRole("listitem", { hidden: true })
        .map((item) => item.textContent)
    ).toEqual(["Sign in before you share your screen", "Have the start page in front"]);
  });

  it("should leave out what the demo does not have", () => {
    rail({ demo: { sections: [{ steps: [{ say: "Hello." }] }] } });

    expect(screen.queryByText("Before you go live")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Opening" })).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("should give the opening and each titled section a heading, and each step one numbered on through the sections", () => {
    rail();

    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Opening", "Walkthrough", "Only if asked"]);
    expect(screen.getAllByRole("heading", { level: 4 }).map((heading) => heading.textContent)).toEqual(["Step 1", "Step 2", "Step 3"]);
    const lists = screen.getAllByRole("list").filter((list) => list.tagName === "OL");
    expect(lists.map((list) => list.getAttribute("start"))).toEqual(["1", "3"]);
  });

  it("should render say and do as markdown, marked for a screen reader, and the check line under them", () => {
    rail();

    expect(screen.getByText("rent statement").tagName).toBe("STRONG");
    expect(screen.getByText("1 9 2026").tagName).toBe("STRONG");
    expect(screen.getAllByText("Say:")).toHaveLength(3);
    expect(screen.getAllByText("Do:")).toHaveLength(2);
    expect(screen.getByText("Check it says £2,800.00 before moving on")).toBeTruthy();
  });

  it("should load each picture lazily from the hub's route, with its caption under it", () => {
    rail();

    // A captioned picture has an empty alt, since its caption describes it, so it is no "img" to a role query.
    const [captioned, bare] = Array.from(document.querySelectorAll("img"));
    expect(captioned?.getAttribute("src")).toBe("/pictures/s01-start.png");
    expect(captioned?.getAttribute("loading")).toBe("lazy");
    expect(captioned?.getAttribute("alt")).toBe("");
    expect(screen.getByText("Start date filled in").tagName).toBe("FIGCAPTION");
    expect(bare?.getAttribute("alt")).toBe("Screenshot for step 3");
  });

  it("should show a picture that will not load as missing, keeping its caption", () => {
    rail();

    fireEvent.error(document.querySelector('img[src="/pictures/s01-start.png"]') as HTMLImageElement);

    expect(screen.getByText("s01-start.png").closest("div")?.textContent).toBe("Picture missing: s01-start.png");
    expect(screen.getByText("Start date filled in")).toBeTruthy();
  });

  it("should switch to the comments and close the demo from its header", () => {
    const props = rail();

    expect(screen.getByRole("button", { name: "Script" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    fireEvent.click(screen.getByRole("button", { name: "Close demo" }));

    expect(props.onView).toHaveBeenCalledWith("comments");
    expect(props.onClose).toHaveBeenCalledOnce();
  });
});

describe("RailSwitch", () => {
  it("should be a named group of two pressed buttons, the shown one pressed", () => {
    const onView = vi.fn();
    render(<RailSwitch view="comments" onView={onView} />);

    const group = screen.getByRole("group", { name: "Right-hand panel" });
    expect(within(group).getByRole("button", { name: "Comments" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: "Script" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(within(group).getByRole("button", { name: "Script" }));
    expect(onView).toHaveBeenCalledWith("script");
  });
});

describe("DemoScriptPage", () => {
  it("should be the script alone, headed from the top of the page, with pictures from the link's route", () => {
    render(<DemoScriptPage token="tok" scenarioId="s1" title="A landlord builds a rent statement" demo={DEMO} />);

    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Demo script");
    expect(screen.getByText("A landlord builds a rent statement")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Opening", "Walkthrough", "Only if asked"]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Step 1", "Step 2", "Step 3"]);
    expect(document.querySelector("img")?.getAttribute("src")).toBe("/api/ui/feedback/review/tok/scenarios/s1/demo-images/s01-start.png");
    expect(screen.queryByRole("button", { name: "Close demo" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Right-hand panel" })).toBeNull();
  });
});
