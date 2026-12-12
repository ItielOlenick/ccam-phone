/**
 * Numbered lists with nested bullets, blank lines between steps, and non-1 starts keep their
 * numbering instead of restarting at 1.
 *
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MarkdownContent } from "../MarkdownContent";

function topLists(container: HTMLElement) {
  return Array.from(container.firstElementChild!.children).filter((el) => /^(OL|UL)$/.test(el.tagName));
}

describe("MarkdownContent lists", () => {
  it("keeps nested bullets inside a numbered step", () => {
    const text =
      "1. **Free gap-closing:**\n   - verify emails;\n   - get carriers.\n2. **Draft** the email.\n3. **Your call:** did it happen?";
    const { container } = render(<MarkdownContent text={text} />);
    const lists = topLists(container);
    expect(lists).toHaveLength(1);
    const ol = lists[0]!;
    expect(ol.tagName).toBe("OL");
    expect(ol.querySelectorAll(":scope > li")).toHaveLength(3);
    const nested = ol.querySelector(":scope > li ul")!;
    expect(nested.querySelectorAll("li")).toHaveLength(2);
    expect(nested.textContent).toContain("get carriers.");
  });

  it("does not split a list on blank lines between steps", () => {
    const { container } = render(<MarkdownContent text={"1. one\n\n2. two\n\n3. three"} />);
    const lists = topLists(container);
    expect(lists).toHaveLength(1);
    expect(lists[0]!.querySelectorAll("li")).toHaveLength(3);
  });

  it("keeps the starting number of a list", () => {
    const { container } = render(<MarkdownContent text={"Intro\n\n3. third\n4. fourth"} />);
    expect(container.querySelector("ol")!.getAttribute("start")).toBe("3");
  });

  it("still ends a list at a following paragraph", () => {
    const { container } = render(<MarkdownContent text={"- a\n- b\n\nAfter the list."} />);
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(container.textContent).toContain("After the list.");
  });

  it("renders a table nested in a numbered step as a table", () => {
    const text =
      "2. Build it.\n3. Compare the options:\n\n   | Option | Score |\n   |---|---|\n   | A | 34 |\n   | B | 38 |\n\n   B is better.\n4. Next.";
    const { container } = render(<MarkdownContent text={text} />);
    const ol = topLists(container)[0]!;
    expect(ol.querySelectorAll(":scope > li")).toHaveLength(3);
    const table = ol.querySelector(":scope > li table")!;
    expect(table).not.toBeNull();
    expect(table.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(ol.textContent).not.toContain("|---|");
    expect(ol.textContent).toContain("B is better.");
  });
});
