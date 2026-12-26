import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Thread } from "../app/src/chat/conversation.tsx";
import { EventDetail, StepOpened, StepsLoad } from "../app/src/item/work.tsx";
import type { TranscriptRow } from "../core/attention/transcript.ts";
import { MOVE_OUT_OF_REACH } from "../core/frames.ts";

describe("a thread before its first page", () => {
  const html = (props: Parameters<typeof Thread>[0]) => renderToStaticMarkup(createElement(Thread, props));

  for (const phone of [false, true]) {
    test(`${phone ? "phone" : "desktop"}: loading says from which Mac; a page that did not come says so with a way to try again, never 'nothing here yet'`, () => {
      expect(html({ phone, rows: undefined })).toContain("Loading the thread…");
      expect(html({ phone, rows: undefined, home: "Demo Mini" })).toContain("Loading from Demo Mini…");
      const failed = html({ phone, rows: undefined, home: "Demo Mini", loadFailed: () => {} });
      expect(failed).toContain("Could not load this chat from Demo Mini");
      expect(failed).toMatch(/>try again</i);
      expect(failed).not.toContain("Nothing here yet");
      expect(html({ phone, rows: [], agentName: "Wren" })).toContain("Nothing here yet");
    });
  }
});

describe("a chat held for a move to a Mac out of reach (plan 096)", () => {
  const html = (props: Parameters<typeof Thread>[0]) => renderToStaticMarkup(createElement(Thread, props));
  const error = `this message may not have been sent: this chat is moving to Mac mini, ${MOVE_OUT_OF_REACH} to use it on this Mac`;

  for (const phone of [false, true]) {
    test(`${phone ? "phone" : "desktop"}: its error line offers Keep It Here; any other error does not, and nor does a view with no way to keep it`, () => {
      expect(html({ phone, rows: [], status: "idle", error, onKeepHere: () => Promise.resolve(null) })).toContain(">Keep It Here<");
      expect(html({ phone, rows: [], status: "idle", error })).not.toContain(">Keep It Here<");
      expect(html({ phone, rows: [], status: "idle", error: "the model refused", onKeepHere: () => Promise.resolve(null) })).not.toContain(">Keep It Here<");
    });
  }
});

describe("a lean step, opened (plan 041)", () => {
  const lean: TranscriptRow = { role: "tool", text: "Bash · ls", tool: { name: "Bash", id: "t1", row: 8 } };
  const shown = (row: TranscriptRow, load: ((n: number) => Promise<null>) | null) =>
    renderToStaticMarkup(createElement(StepsLoad.Provider, { value: load }, createElement(StepOpened, { row, running: false })));

  test("waits for its whole step where it can be fetched; a whole row, or one with nothing to fetch it, shows what it has", () => {
    expect(shown(lean, () => Promise.resolve(null))).toContain("Loading this step…");
    expect(shown(lean, null)).toContain("no output was recorded");
    const whole: TranscriptRow = { role: "tool", text: "Bash · ls", tool: { name: "Bash", input: "ls", output: "a.ts" } };
    expect(shown(whole, () => Promise.resolve(null))).toContain("a.ts");
  });
});

describe("a lean event, opened (plan 043)", () => {
  const lean: TranscriptRow = { role: "event", text: "background task", summary: "done", detail: null, row: 9 };
  const shownEvent = (row: TranscriptRow, load: ((n: number) => Promise<null>) | null) =>
    renderToStaticMarkup(createElement(StepsLoad.Provider, { value: load }, createElement(EventDetail, { row })));
  const shownStep = (row: TranscriptRow, load: ((n: number) => Promise<null>) | null) =>
    renderToStaticMarkup(createElement(StepsLoad.Provider, { value: load }, createElement(StepOpened, { row, running: false })));

  test("waits for its detail, in a stretch of steps and on its own line; a whole event shows its own", () => {
    expect(shownStep(lean, () => Promise.resolve(null))).toContain("Loading this step…");
    expect(shownEvent(lean, () => Promise.resolve(null))).toContain("Loading…");
    expect(shownStep(lean, null)).toContain("nothing more was recorded");
    const whole: TranscriptRow = { role: "event", text: "background task", summary: "done", detail: "all 42 passed" };
    expect(shownStep(whole, () => Promise.resolve(null))).toContain("all 42 passed");
    expect(shownEvent(whole, () => Promise.resolve(null))).toContain("all 42 passed");
  });
});
