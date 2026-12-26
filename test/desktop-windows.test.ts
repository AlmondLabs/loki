import { describe, expect, test } from "bun:test";
import { linkLeavesLoki, mainWindowOptions, sameOrigin, settingsWindowOptions, WINDOW_GROUND } from "../desktop/windows.ts";

describe("the windows' look", () => {
  test("on the Mac the window is solid on loki's ground with hidden titlebar and inset traffic lights; elsewhere it is frameless", () => {
    const mac = mainWindowOptions("macos", "/p.cjs");
    expect(mac).toMatchObject({
      width: 1440,
      height: 900,
      minWidth: 900,
      minHeight: 600,
      titleBarStyle: "hidden",
      backgroundColor: WINDOW_GROUND,
      webPreferences: { preload: "/p.cjs", contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    expect(mac.transparent).toBeUndefined();
    expect(mac.vibrancy).toBeUndefined();
    expect(mainWindowOptions("windows", "/p.cjs")).toMatchObject({ frame: false, backgroundColor: WINDOW_GROUND });
    expect(mainWindowOptions("linux", "/p.cjs").vibrancy).toBeUndefined();
  });

  test("on Windows and Linux both windows carry loki's icon; the Mac takes it from the app", () => {
    expect(mainWindowOptions("windows", "/p.cjs", "/icon.png").icon).toBe("/icon.png");
    expect(settingsWindowOptions("linux", "/p.cjs", "/icon.png").icon).toBe("/icon.png");
    expect(mainWindowOptions("macos", "/p.cjs", "/icon.png").icon).toBeUndefined();
  });

  test("the settings window is smaller and has the same chrome", () => {
    const macSettings = settingsWindowOptions("macos", "/p.cjs");
    expect(macSettings).toMatchObject({ width: 820, height: 600, minWidth: 680, minHeight: 460, backgroundColor: WINDOW_GROUND });
    expect(macSettings.vibrancy).toBeUndefined();
  });
});

describe("where a link may go", () => {
  test("http, https and mailto leave loki for the browser; file, smb and other schemes go nowhere", () => {
    expect(linkLeavesLoki("https://example.com")).toBe(true);
    expect(linkLeavesLoki("mailto:a@example.com")).toBe(true);
    expect(linkLeavesLoki("file:///etc/passwd")).toBe(false);
    expect(linkLeavesLoki("smb://host/share")).toBe(false);
    expect(linkLeavesLoki("vscode://open")).toBe(false);
    expect(linkLeavesLoki("not a url")).toBe(false);
  });

  test("the window never navigates away from loki's own page", () => {
    expect(sameOrigin("loki://app/index.html#x", "loki://app")).toBe(true);
    expect(sameOrigin("https://example.com", "loki://app")).toBe(false);
  });
});
