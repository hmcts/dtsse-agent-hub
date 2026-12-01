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
  it("should show the plain label with no arrow when the project has one link", () => {
    render(<LinkSwitcher label="Version 1" others={[]} />);

    expect(screen.getByText("Version 1")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("should open a menu of the other links, each in a new tab", () => {
    render(<LinkSwitcher label="Version 1" others={OTHERS} />);
    const trigger = screen.getByRole("button", { name: "Version 1" });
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

  it("should close on Escape and put focus back on the button", () => {
    render(<LinkSwitcher label="Version 1" others={OTHERS} />);
    const trigger = screen.getByRole("button", { name: "Version 1" });
    fireEvent.click(trigger);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("should close on an outside click and after choosing an item", () => {
    render(<LinkSwitcher label="Version 1" others={OTHERS} />);
    fireEvent.click(screen.getByRole("button", { name: "Version 1" }));

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Version 1" }));
    fireEvent.click(screen.getAllByRole("menuitem")[1]!);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
