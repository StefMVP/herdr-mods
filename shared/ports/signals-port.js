// @ts-check
// Event-only SignalPort for Fleet and Land failure alerts.
// Returns an empty array when healthy/idle so zero pixels are rendered.

const DEFAULT_RECENT_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * @typedef {{
 *   kind: "gate_failed" | "worker_orphaned" | "land_blocked",
 *   label: string,
 *   detail: string,
 * }} SignalAlert
 */

/**
 * @param {unknown} raw
 * @returns {number | null}
 */
function parseTs(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 0 && raw < 1e11 ? raw * 1000 : raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw.trim());
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * Pure extractor: returns `[]` when healthy/idle; emits compact `SignalAlert`
 * entries ONLY on real gate failures, orphaned workers, or blocked land submissions.
 * @param {any} fleetSnapshot
 * @param {any} landStatus
 * @param {number} [now]
 * @param {number} [recentWindowMs]
 * @returns {SignalAlert[]}
 */
export function extractAlertSignals(fleetSnapshot, landStatus, now = Date.now(), recentWindowMs = DEFAULT_RECENT_WINDOW_MS) {
  /** @type {SignalAlert[]} */
  const alerts = [];

  if (fleetSnapshot && typeof fleetSnapshot === "object") {
    const jobs = Array.isArray(fleetSnapshot.jobs)
      ? fleetSnapshot.jobs
      : Array.isArray(fleetSnapshot)
        ? fleetSnapshot
        : [];

    const failedJobs = jobs.filter(j => {
      if (!j || typeof j !== "object") return false;
      const status = String(j.status ?? j.state ?? "").toLowerCase();
      const failed = status === "failed" || status === "error" || (typeof j.exit_code === "number" && j.exit_code !== 0);
      if (!failed) return false;
      const ts = parseTs(j.finished_at ?? j.updated_at ?? j.ended_at);
      return ts == null || (now - ts <= recentWindowMs);
    });

    if (failedJobs.length > 0) {
      const first = failedJobs[0];
      const name = first.name || first.id || "job";
      alerts.push({
        kind: "gate_failed",
        label: failedJobs.length === 1 ? "Gate failed" : `${failedJobs.length} gates failed`,
        detail: `${name}${first.detail ? `: ${first.detail}` : ""}`,
      });
    }

    const explicitOrphans = Array.isArray(fleetSnapshot.orphans) ? fleetSnapshot.orphans : [];
    const jobOrphans = jobs.filter(j => {
      const status = String(j?.status ?? j?.state ?? "").toLowerCase();
      return status === "orphaned" || j?.orphaned === true;
    });
    const orphanCount = explicitOrphans.length + jobOrphans.length;
    if (orphanCount > 0) {
      alerts.push({
        kind: "worker_orphaned",
        label: orphanCount === 1 ? "1 orphan" : `${orphanCount} orphans`,
        detail: "Orphaned worker detected; inspect with fleet status",
      });
    }
  }

  if (landStatus && typeof landStatus === "object") {
    const items = Array.isArray(landStatus.submissions)
      ? landStatus.submissions
      : Array.isArray(landStatus.queue)
        ? landStatus.queue
        : Array.isArray(landStatus)
          ? landStatus
          : [landStatus];

    const blocked = items.filter(item => {
      if (!item || typeof item !== "object") return false;
      const st = String(item.status ?? item.state ?? "").toLowerCase();
      return st === "failed" || st === "blocked" || st === "rejected";
    });

    if (blocked.length > 0) {
      const first = blocked[0];
      const detail = first.reason || first.error || first.branch || first.id || "Land submission blocked";
      alerts.push({
        kind: "land_blocked",
        label: blocked.length === 1 ? "Land blocked" : `${blocked.length} land blocked`,
        detail: String(detail),
      });
    }
  }

  return alerts;
}

/**
 * Adapter querying `fleet` for recent job and orphan status.
 */
export class FleetSignalAdapter {
  /** @param {{ execFn?: Function }} [deps] */
  constructor({ execFn } = {}) {
    this.execFn = execFn;
  }

  async poll() {
    if (typeof this.execFn !== "function") return null;
    try {
      const res = await this.execFn("fleet", ["status", "--json"], { timeout: 3000 });
      if (res?.code === 0 && res.stdout?.trim()) return JSON.parse(res.stdout);
    } catch {
      // Fleet unavailable or offline; stay silent.
    }
    return null;
  }
}

/**
 * Adapter querying `land` for blocked or failed submissions.
 */
export class LandSignalAdapter {
  /** @param {{ execFn?: Function }} [deps] */
  constructor({ execFn } = {}) {
    this.execFn = execFn;
  }

  async poll() {
    if (typeof this.execFn !== "function") return null;
    try {
      const res = await this.execFn("land", ["status", "--json"], { timeout: 3000 });
      if (res?.code === 0 && res.stdout?.trim()) return JSON.parse(res.stdout);
    } catch {
      // Land CLI unavailable or idle; stay silent.
    }
    return null;
  }
}

/**
 * Polls both signal adapters and extracts active failure alerts.
 * @param {{ execFn?: Function, now?: number }} [opts]
 * @returns {Promise<SignalAlert[]>}
 */
export async function pollAlertSignals({ execFn, now = Date.now() } = {}) {
  const fleet = new FleetSignalAdapter({ execFn });
  const land = new LandSignalAdapter({ execFn });
  const [fleetSnap, landSnap] = await Promise.all([fleet.poll(), land.poll()]);
  return extractAlertSignals(fleetSnap, landSnap, now);
}
