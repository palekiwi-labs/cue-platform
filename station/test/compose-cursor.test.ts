import assert from "node:assert/strict";
import { test } from "node:test";
import type { TUI } from "@earendil-works/pi-tui";
import { BAR_CURSOR, BLOCK_CURSOR, DEFAULT_CURSOR } from "../../src/lib/tui/cursor-shape.js";
import { ComposeBox } from "../src/popup.js";

function fakeTui() {
  const written: string[] = [];
  let hardware = false;
  const tui = {
    terminal: { rows: 30, columns: 80, write: (d: string) => written.push(d) },
    requestRender() {},
    getShowHardwareCursor: () => hardware,
    setShowHardwareCursor: (on: boolean) => { hardware = on; },
  } as unknown as TUI;
  return { tui, written, hardware: () => hardware };
}

test("compose box shows the bar while open and the block once released", () => {
  const t = fakeTui();
  const box = new ComposeBox(t.tui, "file.ts:3", "");
  box.render(60);
  assert.deepEqual(t.written, [BAR_CURSOR]);
  assert.equal(t.hardware(), true);
  box.release();
  box.render(60);
  assert.deepEqual(t.written, [BAR_CURSOR, BLOCK_CURSOR]);
  assert.equal(t.hardware(), false);
});

test("releasing on quit restores the terminal default shape", () => {
  const t = fakeTui();
  const box = new ComposeBox(t.tui, "file.ts:3", "");
  box.render(60);
  box.release(true);
  assert.deepEqual(t.written, [BAR_CURSOR, DEFAULT_CURSOR]);
});
