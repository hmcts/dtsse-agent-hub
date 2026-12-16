// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectBoxes } from "./boxes.ts";

// jsdom lays nothing out, so each element is given its rectangle by a data-rect="x,y,width,height"
// attribute; one without is not shown
function stubLayout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [x, y, width, height] = (this.getAttribute("data-rect") ?? "0,0,0,0").split(",").map(Number);
    return { left: x, top: y, width, height, right: x + width, bottom: y + height, x, y, toJSON: () => ({}) } as DOMRect;
  });
}

describe("collectBoxes", () => {
  beforeEach(() => {
    stubLayout();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("should record headings, links, buttons, controls, tables and text in the region, and the frame's named elements, when the page has them", () => {
    // Arrange
    document.body.innerHTML = `
      <header><a href="/" data-rect="0,0,200,40">Court and tribunal hearings</a></header>
      <main>
        <h1 data-rect="10,100,600,50">Find a  court</h1>
        <p data-rect="10,160,600,20">Search by <strong>name</strong></p>
        <table data-rect="10,200,600,100">
          <thead><tr data-rect="10,200,600,30"><th>Court</th><th>Time</th></tr></thead>
          <tbody><tr data-rect="10,230,600,30"><td>Oxford</td><td><a href="/o" data-rect="300,230,50,20">10am</a></td></tr></tbody>
        </table>
        <input id="q" type="text" data-rect="10,320,300,40"><label for="q" data-rect="10,300,100,20">Court name</label>
        <input id="r" type="radio" data-rect="10,380,20,20"><label for="r" data-rect="40,380,100,20">Crown</label>
        <button data-rect="10,420,120,40">Continue</button>
        <p>Not shown</p>
      </main>`;

    // Act
    const result = collectBoxes("main");

    // Assert
    expect(result.boxes).toEqual(
      expect.arrayContaining([
        { role: "link", text: "Court and tribunal hearings", frame: true, x: 0, y: 0, width: 200, height: 40 },
        { role: "heading", text: "Find a court", x: 10, y: 100, width: 600, height: 50 },
        { role: "text", text: "Search by name", x: 10, y: 160, width: 600, height: 20 },
        { role: "table", table: 0, x: 10, y: 200, width: 600, height: 100 },
        { role: "columns", table: 0, text: "Court | Time", x: 10, y: 200, width: 600, height: 30 },
        { role: "row", table: 0, text: "Oxford | 10am", x: 10, y: 230, width: 600, height: 30 },
        { role: "link", text: "10am", x: 300, y: 230, width: 50, height: 20 },
        { role: "control", text: "Court name", x: 10, y: 320, width: 300, height: 40 },
        { role: "control", text: "Crown", x: 40, y: 380, width: 100, height: 20 },
        { role: "button", text: "Continue", x: 10, y: 420, width: 120, height: 40 }
      ])
    );
    expect(result.boxes.filter((box) => box.text === "Not shown")).toHaveLength(0);
  });

  it("should name a control by the elements it is labelled by, or by its own label, when it has no label element", () => {
    // Arrange
    document.body.innerHTML = `
      <main>
        <span id="day">Day</span><span id="month">month</span>
        <input type="text" aria-labelledby="day month" data-rect="10,100,200,40">
        <input type="text" aria-label="Year" data-rect="10,160,200,40">
      </main>`;

    // Act
    const result = collectBoxes("main");

    // Assert
    expect(result.boxes.filter((box) => box.role === "control")).toEqual([
      { role: "control", text: "Day month", x: 10, y: 100, width: 200, height: 40 },
      { role: "control", text: "Year", x: 10, y: 160, width: 200, height: 40 }
    ]);
  });

  it("should record text only once, on the innermost element holding all of it, and not inside a named element", () => {
    // Arrange
    document.body.innerHTML = `
      <main>
        <div data-rect="0,0,500,40"><p data-rect="0,0,500,20"><span data-rect="0,0,200,20">Opening times</span></p></div>
        <a href="/x" data-rect="0,50,100,20"><span data-rect="0,50,100,20">Read more</span></a>
      </main>`;

    // Act
    const { boxes } = collectBoxes("main");

    // Assert
    expect(boxes.filter((box) => box.text === "Opening times")).toEqual([{ role: "text", text: "Opening times", x: 0, y: 0, width: 200, height: 20 }]);
    expect(boxes.filter((box) => box.text === "Read more").map((box) => box.role)).toEqual(["link"]);
  });

  it("should add the scroll position, so positions are in the full-page screenshot's pixels", () => {
    // Arrange
    document.body.innerHTML = `<main><h1 data-rect="10,20,300,40">Results</h1></main>`;
    vi.spyOn(window, "scrollY", "get").mockReturnValue(500);

    // Act
    const { boxes } = collectBoxes("main");

    // Assert
    expect(boxes).toEqual([{ role: "heading", text: "Results", x: 10, y: 520, width: 300, height: 40 }]);
  });

  it("should record the frame's elements only, when the page has no such region", () => {
    // Arrange
    document.body.innerHTML = `<h1 data-rect="0,0,100,40">Sign in</h1><p data-rect="0,50,100,20">Text</p>`;

    // Act
    const { boxes } = collectBoxes("main");

    // Assert
    expect(boxes).toEqual([{ role: "heading", text: "Sign in", frame: true, x: 0, y: 0, width: 100, height: 40 }]);
  });
});
