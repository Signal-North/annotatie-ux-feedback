// What the page copy writes down for an element. The browser's side of it is proven in e2e/capture.spec.ts.
import { describe, expect, it } from "vitest";
import { neededDeclarations, setByTag, type Style, type TagDefaults } from "../src/capture/declarations.js";

type Props = Record<string, string>;
const live = (p: Props): Style & ArrayLike<string> => ({ ...Object.keys(p), length: Object.keys(p).length, getPropertyValue: (n: string) => p[n] ?? "" });
const defaults = (p: Props, sets: string[] = []): TagDefaults => ({ getPropertyValue: (n) => p[n] ?? "", sets: (n) => sets.includes(n) });

describe("the styles the page copy needs", () => {
  const box = { "border-top-style": "none", "border-top-width": "0px", "border-top-color": "rgb(0, 0, 0)", color: "rgb(0, 0, 0)" };

  it("writes a zero border width once the border has a style (Tailwind's `border: 0 solid`)", () => {
    expect(neededDeclarations(live({ ...box, "border-top-style": "solid" }), live(box), defaults(box))).toEqual(["border-top-style:solid", "border-top-width:0px"]);
    expect(neededDeclarations(live(box), live(box), defaults(box))).toEqual([]);
  });

  it.each(["outline", "column-rule"])("does the same for %s", (line) => {
    const none = { [`${line}-style`]: "none", [`${line}-width`]: "0px" };
    expect(neededDeclarations(live({ ...none, [`${line}-style`]: "solid" }), null, defaults(none))).toContain(`${line}-width:0px`);
  });

  it("writes a line's default colour when the text has another", () => {
    const red = { ...box, "border-top-style": "solid", "border-top-width": "2px", color: "rgb(255, 0, 0)" };
    expect(neededDeclarations(live(red), live(box), defaults(box))).toContain("border-top-color:rgb(0, 0, 0)");
  });

  it("leaves a line the browser itself draws alone, so a plain button keeps its native look", () => {
    const button = { "border-top-style": "outset", "border-top-width": "2px", "border-top-color": "rgb(0, 0, 0)", color: "rgb(9, 9, 9)" };
    expect(neededDeclarations(live(button), live(button), defaults(button))).toEqual([]);
  });

  it("writes an inherited value equal to the parent's where the tag sets its own", () => {
    const font = { "font-size": "16px" };
    expect(neededDeclarations(live(font), live(font), defaults({ "font-size": "32px" }, ["font-size"]))).toEqual(["font-size:16px"]);
    expect(neededDeclarations(live(font), live(font), defaults(font))).toEqual([]);
  });

  it("writes an inherited value equal to the default where the parent has another", () => {
    expect(neededDeclarations(live({ "text-wrap-mode": "wrap" }), live({ "text-wrap-mode": "nowrap" }), defaults({ "text-wrap-mode": "wrap" }))).toEqual(["text-wrap-mode:wrap"]);
  });

  it("writes a size equal to an empty box's, and a zero minimum inside flex", () => {
    const d = { height: "0px", width: "84px", "min-width": "0px" };
    expect(neededDeclarations(live(d), live({ display: "block" }), defaults(d))).toEqual(["height:0px", "width:84px"]);
    expect(neededDeclarations(live(d), live({ display: "flex" }), defaults(d))).toContain("min-width:0px");
  });

  it("writes what an attribute of the same name would otherwise decide", () => {
    const black = { fill: "rgb(0, 0, 0)" };
    expect(neededDeclarations(live(black), live(black), defaults(black), (n) => n === "fill")).toEqual(["fill:rgb(0, 0, 0)"]);
  });

  it("finds what a tag sets by giving it an unusual parent", () => {
    expect([...setByTag(live({ "font-size": "14px", color: "rgb(1, 2, 3)" }), live({ "font-size": "7px", color: "rgb(1, 2, 3)" }))]).toEqual(["font-size"]);
  });
});
