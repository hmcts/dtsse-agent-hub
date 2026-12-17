/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PersonPicker } from "@/components/actions/PersonPicker";
import { PickerFallback } from "@/components/actions/PickerFallback";

const SELF = { oid: "oid-me", name: "Me Myself" };
const ADA = { oid: "oid-ada", name: "Ada Lovelace", email: "ada@example.com" };

function answering(candidates: unknown[]): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ people: candidates }));
    })
  );
  return calls;
}

function person(container: HTMLElement): string {
  return (container.querySelector('input[name="person"]') as HTMLInputElement).value;
}

async function type(value: string): Promise<void> {
  fireEvent.change(screen.getByRole("combobox", { name: "Person" }), { target: { value } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PickerFallback", () => {
  it("should keep the person the address names in the form when the picker is still loading", () => {
    const { container } = render(<PickerFallback person="oid-ada" />);

    expect(person(container)).toBe("oid-ada");
  });

  it("should keep no one in the form when the address names no one", () => {
    const { container } = render(<PickerFallback person="" />);

    expect(person(container)).toBe("");
  });
});

describe("PersonPicker", () => {
  it("should submit nobody and say everyone when nothing is chosen", () => {
    const { container } = render(<PersonPicker initial={null} self={SELF} />);

    expect(person(container)).toBe("");
    expect(screen.getByText("everyone")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show everyone" })).toBeNull();
  });

  it("should submit the person the page was opened on when the address names one", () => {
    const { container } = render(<PersonPicker initial={{ oid: ADA.oid, name: ADA.name }} self={SELF} />);

    expect(person(container)).toBe(ADA.oid);
    expect(screen.getByText(ADA.name)).toBeTruthy();
  });

  it("should ask for people for the action log and offer a match when a name is typed", async () => {
    const calls = answering([ADA]);
    const { container } = render(<PersonPicker initial={null} self={SELF} />);

    await type("ada");
    fireEvent.click(screen.getByRole("option", { name: /Ada Lovelace/ }));

    expect(calls).toEqual(["/api/ui/people?for=actions&q=ada"]);
    expect(person(container)).toBe(ADA.oid);
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("should choose the highlighted match when Enter is pressed", async () => {
    answering([ADA]);
    const { container } = render(<PersonPicker initial={null} self={SELF} />);

    await type("ada");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });

    expect(person(container)).toBe(ADA.oid);
  });

  it("should go back to everyone when Show everyone is pressed", () => {
    const { container } = render(<PersonPicker initial={{ oid: ADA.oid, name: ADA.name }} self={SELF} />);

    fireEvent.click(screen.getByRole("button", { name: "Show everyone" }));

    expect(person(container)).toBe("");
  });

  it("should choose the reader themselves when Show only me is pressed, and stop offering it", () => {
    const { container } = render(<PersonPicker initial={null} self={SELF} />);

    fireEvent.click(screen.getByRole("button", { name: "Show only me" }));

    expect(person(container)).toBe(SELF.oid);
    expect(screen.queryByRole("button", { name: "Show only me" })).toBeNull();
  });

  it("should keep the filter and its buttons when the lookup says something", async () => {
    answering([]);
    render(<PersonPicker initial={{ oid: ADA.oid, name: ADA.name }} self={SELF} />);

    await type("zz");

    expect(screen.getByText("Nobody who has used the hub matches.")).toBeTruthy();
    expect(screen.getByText(ADA.name)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show everyone" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show only me" })).toBeTruthy();
  });

  it("should refuse to submit and say why when text was typed and not picked", async () => {
    answering([ADA]);
    render(<PersonPicker initial={null} self={SELF} />);
    const box = screen.getByRole("combobox") as HTMLInputElement;

    await type("ada");
    fireEvent.keyDown(box, { key: "Escape" });

    let valid = true;
    act(() => {
      valid = box.checkValidity();
    });

    expect(valid).toBe(false);
    expect(screen.getByText("Choose a person from the list, or clear the box.")).toBeTruthy();
  });

  it("should allow submitting when a person is picked or the box is cleared", async () => {
    answering([ADA]);
    render(<PersonPicker initial={null} self={SELF} />);
    const box = screen.getByRole("combobox") as HTMLInputElement;

    await type("ada");
    fireEvent.click(screen.getByRole("option", { name: /Ada Lovelace/ }));
    expect(box.checkValidity()).toBe(true);

    await type("zz");
    expect(box.checkValidity()).toBe(false);
    await type("");
    expect(box.checkValidity()).toBe(true);
    expect(screen.queryByText("Choose a person from the list, or clear the box.")).toBeNull();
  });

  it.each(["Show everyone", "Show only me"])("should clear the typed text so the form can be submitted when %s is pressed", async (button) => {
    answering([]);
    render(<PersonPicker initial={{ oid: ADA.oid, name: ADA.name }} self={SELF} />);
    const box = screen.getByRole("combobox") as HTMLInputElement;

    await type("zz");
    expect(box.checkValidity()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: button }));

    expect(box.value).toBe("");
    expect(box.checkValidity()).toBe(true);
  });

  it("should not say nobody matches when a person has just been picked", async () => {
    answering([ADA]);
    render(<PersonPicker initial={null} self={SELF} />);

    await type("ada");
    fireEvent.click(screen.getByRole("option", { name: /Ada Lovelace/ }));

    expect(screen.queryByText("Nobody who has used the hub matches.")).toBeNull();
  });

  it("should say nobody matches when the lookup finds no one", async () => {
    answering([]);
    render(<PersonPicker initial={null} self={SELF} />);

    await type("zz");

    expect(screen.getByText("Nobody who has used the hub matches.")).toBeTruthy();
  });

  it("should say how short a query may be when it is too short", async () => {
    answering([]);
    render(<PersonPicker initial={null} self={SELF} />);

    await type("a");

    expect(screen.getByText("Type at least 2 letters.")).toBeTruthy();
  });

  it("should say the search failed when the lookup fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 500 }))
    );
    render(<PersonPicker initial={null} self={SELF} />);

    await type("ada");

    expect(screen.getByText("Search is not working just now. Try again.")).toBeTruthy();
  });
});
