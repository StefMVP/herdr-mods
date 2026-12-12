import test from "node:test";
import assert from "node:assert/strict";

import {
  ActivityScreens,
  SCREEN_INTERVAL,
  SCREEN_MAX_AGE,
  countBySpace,
  observeScreen,
  threadActivity,
  workingUnits,
} from "../shared/activity.js";
import { desktopObservation, desktopThread, screenTarget } from "../shared/desktop-activity.js";
import { readScreen, rowsToText, shouldPublishScreens } from "../mods/spaces-working/main.js";

test("rowsToText joins cells, handles empty cells and wrapped rows", () => {
  const result = {
    total: 3,
    rows: [
      { cells: [{ text: "─", wide: false }, { text: "─", wide: false }], wrapped: false },
      { cells: [{ text: ">", wide: false }, { text: "", wide: false }, { text: "h", wide: false }], wrapped: true },
      { cells: [{ text: "i", wide: false }, { text: "", wide: false }], wrapped: false },
    ],
  };
  assert.equal(rowsToText(result), "──\n> hi");
});

test("readScreen uses terminalRows in-process fast path when attached", async () => {
  let hcCalled = 0;
  const terminalRowsFn = (_addr, from, count) => {
    if (count === 1) return { total: 2, rows: [{ cells: [{ text: "a", wide: false }], wrapped: false }] };
    assert.equal(from, 0);
    assert.equal(count, 2);
    return {
      total: 2,
      rows: [
        { cells: [{ text: "a", wide: false }], wrapped: false },
        { cells: [{ text: "b", wide: false }], wrapped: false },
      ],
    };
  };
  const hcFn = async () => {
    hcCalled++;
    return { code: 0, stdout: JSON.stringify({ how: "screen", complete: true, text: "hc" }) };
  };

  const res = await readScreen("t1", "in_process_then_hc", terminalRowsFn, hcFn);
  assert.deepEqual(res, { how: "screen", complete: true, text: "a\nb" });
  assert.equal(hcCalled, 0);
});

test("readScreen falls back to hc read when terminalRows returns null or mode is hc_only", async () => {
  let hcCalls = 0;
  const hcFn = async args => {
    hcCalls++;
    assert.deepEqual(args, ["read", "remote/t9", "--json"]);
    return { code: 0, stdout: JSON.stringify({ how: "screen", complete: true, text: "from-hc" }) };
  };

  const fallback = await readScreen("remote/t9", "in_process_then_hc", () => null, hcFn);
  assert.deepEqual(fallback, { how: "screen", complete: true, text: "from-hc" });
  assert.equal(hcCalls, 1);

  const forced = await readScreen(
    "remote/t9",
    "hc_only",
    () => ({ total: 1, rows: [{ cells: [{ text: "ignored", wide: false }], wrapped: false }] }),
    hcFn,
  );
  assert.deepEqual(forced, { how: "screen", complete: true, text: "from-hc" });
  assert.equal(hcCalls, 2);
});

test("observeScreen detects antigravity, claude, codex, and blocked states", () => {
  const agWorking = [
    "──────────",
    "> build feature",
    "──────────",
    "esc to cancel  · 2 tasks",
  ].join("\n");
  assert.deepEqual(observeScreen(agWorking), {
    activity: "working-composer",
    app: "antigravity",
    forks: 2,
  });

  const blocked = [
    "Do you want to proceed?",
    "❯ 1. Yes",
    "  2. No",
    "enter to confirm · esc to cancel",
  ].join("\n");
  assert.equal(observeScreen(blocked).activity, "blocked");
});

test("shouldPublishScreens suppresses idle churn and refreshes active samples before expiry", () => {
  const activeSample = {
    t1: { revision: "r1", started: 1000, observation: { activity: "working-composer", app: "claude-code", forks: 0 } },
  };
  const refreshedSample = {
    t1: { revision: "r1", started: 4000, observation: { activity: "working-composer", app: "claude-code", forks: 0 } },
  };
  assert.equal(shouldPublishScreens(activeSample, activeSample, 2000, { allowRefresh: true }), false);
  assert.equal(shouldPublishScreens(activeSample, refreshedSample, 4000, { allowRefresh: false }), false);
  assert.equal(
    shouldPublishScreens(activeSample, refreshedSample, 1000 + SCREEN_MAX_AGE - SCREEN_INTERVAL, { allowRefresh: true }),
    true,
  );
});

test("ActivityScreens expires stale samples and countBySpace attributes descendants", async () => {
  const screens = new ActivityScreens();
  let now = 1000;
  const term = {
    address: "t1",
    state: "live",
    pid: 123,
    created_ms: 1,
    turn: 1,
    status_ms: 1,
    status: "idle",
    report: { app: "antigravity" },
  };
  const target = screenTarget(term);
  await screens.poll(
    [target],
    async () => ({
      how: "screen",
      complete: true,
      text: "──────────\n> task\n──────────\nesc to cancel",
    }),
    () => {},
    () => now,
  );

  assert.equal(desktopObservation(term, screens.sample(target, now), now)?.activity, "working-composer");
  now += SCREEN_MAX_AGE + 1;
  assert.equal(desktopObservation(term, screens.sample(target, now), now), null);

  const thread = desktopThread(term, "idle", { activity: "working-composer", app: "antigravity", forks: 1 }, true);
  assert.equal(workingUnits(thread), 2);
  assert.equal(threadActivity({ live: false, agent: true, shown: "working" }, null).phase, "unavailable");

  const counts = countBySpace(
    [{ id: "sp1", machine: null }],
    [
      { address: "t1", paneSpace: "sp1", units: 1 },
      { address: "t2", parent: "t1", units: 2 },
    ],
  );
  assert.equal(counts.get("sp1"), 3);
});
