import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { Workbench } from "../app/src/dev/workbench.tsx";

describe("the workbench", () => {
  test("draws every section, with Notion surface cards on the floating layer", () => {
    const out = renderToStaticMarkup(createElement(Workbench));
    for (const section of ["Elevated surfaces over content", "Roles", "Type", "Controls", "A turn", "Plan", "A list", "Flow&#x27;s cards"])
      expect(out).toContain(`>${section}</h2>`);
    expect(out).toMatch(/class="[^"]*\bsurface\b/);
    expect(out).toContain('data-proposal="approval"');
    expect(out).toContain('aria-label="Mark as Read"');
    expect(out).toContain("Allow the agent to run “Edit notes.txt”?");
  });

  test("is mounted only by the development server, never by a production build", () => {
    const main = readFileSync(join(import.meta.dirname, "..", "app", "src", "main.tsx"), "utf8");
    expect(main).toMatch(
      /if \(import\.meta\.env\.DEV && new URLSearchParams\(location\.search\)\.has\("workbench"\)\) await import\("\.\/dev\/mount-workbench"\);/,
    );
  });
});
