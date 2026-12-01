/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LinkSwitcher } from "@/components/feedback/LinkSwitcher";

afterEach(cleanup);

const OTHERS = [
  { label: "PCS Frontend", href: "/review/aaa" },
  { label: "PCS API", href: "/review/bbb" }
];

describe("LinkSwitcher", () => {
  it("should render nothing when the project has one link", () => {
    const { container } = render(<LinkSwitcher others={[]} />);

    expect(container.innerHTML).toBe("");
  });

  it("should open a menu of the other links, each in a new tab", () => {
    render(<LinkSwitcher others={OTHERS} />);
    const trigger = screen.getByRole("button", { name: "Other links" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);

    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["PCS Frontend", "PCS API"]);
    expect(items.map((item) => item.getAttribute("href"))).toEqual(["/review/aaa", "/review/bbb"]);
    for (const item of items) {
      expect(item.getAttribute("target")).toBe("_blank");
      expect(item.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(document.activeElement).toBe(items[0]);
  });

  it("should open on ArrowDown from the button and move focus with the arrow keys when open", () => {
    render(<LinkSwitcher others={OTHERS} />);
    const trigger = screen.getByRole("button", { name: "Other links" });

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const items = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
  });

  it("should close on Tab", () => {
    render(<LinkSwitcher others={OTHERS} />);
    fireEvent.click(screen.getByRole("button", { name: "Other links" }));

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab" });

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should close on Escape and put focus back on the button", () => {
    render(<LinkSwitcher others={OTHERS} />);
    const trigger = screen.getByRole("button", { name: "Other links" });
    fireEvent.click(trigger);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("should close on an outside click", () => {
    render(<LinkSwitcher others={OTHERS} />);
    fireEvent.click(screen.getByRole("button", { name: "Other links" }));

    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("should close and put focus back on the button after choosing an item", () => {
    render(<LinkSwitcher others={OTHERS} />);
    const trigger = screen.getByRole("button", { name: "Other links" });
    fireEvent.click(trigger);

    fireEvent.click(screen.getAllByRole("menuitem")[1]!);

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
