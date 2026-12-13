import { ActivityScreens, SCREEN_INTERVAL, SCREEN_MAX_AGE, countBySpace, workingUnits } from "../shared/activity.js";
import { desktopObservation, desktopThread, screenTarget } from "../shared/desktop-activity.js";
import { readScreen, shouldPublishScreens } from "../mods/spaces-working/main.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseSeed(argv) {
  const idx = argv.indexOf("--seed");
  if (idx !== -1 && argv[idx + 1]) return Number(argv[idx + 1]) || 1;
  return 1;
}

function emit(event, detail) {
  console.log(JSON.stringify({ event, detail }));
}

function failInvariant(name, detail) {
  console.log(JSON.stringify({ event: "invariant", name, detail }));
  process.exit(1);
}

const seed = parseSeed(process.argv);
const rand = mulberry32(seed);
let now = 10_000;

const screens = new ActivityScreens();
let published = {};

const WORKING_TEXT = [
  "──────────",
  "> build feature",
  "──────────",
  "esc to cancel",
].join("\n");

const IDLE_TEXT = "prompt$ ";

const term = {
  address: "t1",
  state: "live",
  pid: 100 + (seed % 50),
  created_ms: 1,
  turn: 1,
  status_ms: 1,
  status: "idle",
  report: { app: "antigravity" },
};

emit("start", { seed });

for (let step = 0; step < 30; step++) {
  const action = Math.floor(rand() * 5);

  if (action === 0) {
    // Advance virtual clock
    now += Math.floor(rand() * (SCREEN_MAX_AGE + 1000));
  } else if (action === 1) {
    // Bump terminal revision or toggle live state
    term.turn += 1;
    term.state = rand() < 0.75 ? "live" : "exited";
  } else if (action === 2) {
    // Poll screen via readScreen (attached terminalRows or fallback hc)
    const attached = rand() < 0.5;
    const isWorking = rand() < 0.6;
    const text = isWorking ? WORKING_TEXT : IDLE_TEXT;
    const target = screenTarget(term);

    const terminalRowsFn = attached
      ? () => ({
          total: text.split("\n").length,
          rows: text.split("\n").map(line => ({
            cells: [...line].map(ch => ({ text: ch, wide: false })),
            wrapped: false,
          })),
        })
      : () => null;

    const hcFn = async () => ({
      code: 0,
      stdout: JSON.stringify({ how: "screen", complete: true, text }),
    });

    await screens.poll(
      [target],
      addr => readScreen(addr, "in_process_then_hc", terminalRowsFn, hcFn),
      () => {},
      () => now,
    );
  } else if (action === 3) {
    // Test publish gate for unchanged samples
    const target = screenTarget(term);
    const sample = screens.sample(target, now);
    const next = sample ? { [term.address]: sample } : {};
    const changed = shouldPublishScreens(published, next, now, { allowRefresh: false });
    if (changed) {
      published = next;
    } else if (shouldPublishScreens(published, published, now, { allowRefresh: false })) {
      failInvariant("publish_gate_prevents_noop_churn", "shouldPublishScreens returned true for identical samples");
    }
  } else {
    // Explicit idle no-op check
    if (shouldPublishScreens(published, published, now, { allowRefresh: true })) {
      failInvariant("publish_gate_prevents_noop_churn", "shouldPublishScreens churned on identical timestamps");
    }
  }

  // Verify invariants on every step
  const rawSample = screens.samples.get(term.address);
  const obs = desktopObservation(term, rawSample, now);
  if (obs && rawSample) {
    if (now - rawSample.started >= SCREEN_MAX_AGE || rawSample.started > now) {
      failInvariant("visible_sample_is_fresh", `stale sample visible at age ${now - rawSample.started}`);
    }
    if (rawSample.revision !== screenTarget(term).revision) {
      failInvariant("visible_sample_matches_revision", "sample from stale revision was visible");
    }
  }

  if (term.state !== "live") {
    const thread = desktopThread(term, "working", obs, true);
    const units = workingUnits(thread);
    if (thread.phase !== "unavailable" || units !== 0) {
      failInvariant("unavailable_counts_zero", `dead terminal counted phase=${thread.phase} units=${units}`);
    }
  }

  const thread = desktopThread(term, term.status, obs, true);
  const counts = countBySpace([{ id: "sp1", machine: null }], [{ address: term.address, paneSpace: "sp1", units: workingUnits(thread) }]);
  if ((counts.get("sp1") ?? 0) < 0) {
    failInvariant("non_negative_space_count", "negative working count");
  }
}

// Invariant: Antigravity transient startup `blocked` (`kind: "auth"`) MUST require screen confirmation.
const agAuthTerm = {
  ...term,
  state: "live",
  status: "blocked",
  report: { app: "antigravity", state: "blocked", kind: "auth", msg: "Sign in required" },
};
const unconfirmedThread = desktopThread(agAuthTerm, "blocked", { activity: "unknown", app: "antigravity", forks: 0 }, true);
if (unconfirmedThread.phase === "blocked") {
  failInvariant("ag_auth_requires_screen_confirmation", `unconfirmed AG auth surfaced phase=${unconfirmedThread.phase}`);
}
const confirmedThread = desktopThread(agAuthTerm, "blocked", { activity: "blocked", app: "antigravity", forks: 0 }, true);
if (confirmedThread.phase !== "blocked") {
  failInvariant("ag_auth_confirmed_screen_surfaces_blocked", `confirmed AG auth screen got phase=${confirmedThread.phase}`);
}

emit("pass", { seed, steps: 30, final_now: now });
