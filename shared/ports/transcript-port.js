// @ts-check
// Pure Ports & Adapters for desktop Clean Reader transcript parsing and view routing.
import { consumeHcMessage } from "./hc-message-port.js";

/** @typedef {"tty" | "clean"} ReaderViewMode */
/** @typedef {"codex" | "claude-code" | "antigravity" | "opencode" | "generic"} AgentAdapterId */
/** @typedef {"user_tty" | "no_terminal" | "split_panes" | "interactive_tty" | "agent_clean"} ViewRouteReason */

export const READER_VIEW_MODES = Object.freeze({
  TTY: "tty",
  CLEAN: "clean",
});

export const ADAPTER_LABELS = Object.freeze({
  codex: "Codex",
  "claude-code": "Claude Code",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  generic: "Agent",
});

const NON_AGENT_PROGRAMS = new Set([
  "shell",
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "csh",
  "tcsh",
  "nu",
  "nushell",
  "pwsh",
  "powershell",
  "cmd",
  "vim",
  "nvim",
  "vi",
  "nano",
  "emacs",
  "helix",
  "hx",
  "less",
  "more",
  "man",
  "htop",
  "btop",
  "top",
  "lazygit",
  "tig",
  "yazi",
  "ranger",
  "lf",
  "tmux",
  "screen",
  "ssh",
  "mosh",
]);

const ANSI_OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_ESC = /\x1b[@-Z\\-_]/g;

const RULE_ONLY = /^[\s─━═╌╍┄┅┈┉\-_=~•·┌┐└┘├┤┬┴┼╭╮╰╯┃│▀▄█░▒▓]+$/;
const DIFF_LINE = /^\s*(?:\d+\s+)?[+-](?:\s|$)/;
const NUMBERED_CODE = /^\s*\d+\s+[+-]/;
const BRAILLE_SPINNER = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s+(.+)$/;

/**
 * Normalizes a preferred view mode to a closed enum value.
 * @param {unknown} raw
 * @returns {ReaderViewMode}
 */
export function normalizeReaderMode(raw) {
  return raw === "clean" ? "clean" : "tty";
}

/**
 * Strips ANSI escape sequences and resolves bare carriage returns.
 * @param {string} raw
 * @returns {string}
 */
export function stripAnsi(raw) {
  if (typeof raw !== "string" || !raw) return "";
  const cleaned = raw
    .replace(ANSI_OSC, "")
    .replace(ANSI_CSI, "")
    .replace(ANSI_ESC, "")
    .replace(/\r\n/g, "\n");
  return cleaned
    .split("\n")
    .map(line => (line.includes("\r") ? line.slice(line.lastIndexOf("\r") + 1) : line))
    .join("\n");
}

/**
 * Fast FNV-1a 32-bit digest for change detection without extra allocations.
 * @param {string} text
 * @returns {string}
 */
export function textDigest(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

/**
 * Returns true if the given program name represents an interactive shell or full-screen TUI.
 * @param {string | null | undefined} programName
 * @returns {boolean}
 */
export function isInteractiveNonAgentProgram(programName) {
  if (typeof programName !== "string" || !programName.trim()) return false;
  const token = programName.trim().toLowerCase().split(/[\s/]+/).pop() ?? "";
  return NON_AGENT_PROGRAMS.has(token);
}

/**
 * Detects which CLI transcript adapter matches the given app/program/screen metadata.
 * @param {string | null | undefined} app
 * @param {string | null | undefined} programName
 * @param {string} [raw]
 * @returns {AgentAdapterId | null}
 */
export function detectAgentAdapter(app, programName, raw = "") {
  const combined = `${app ?? ""} ${programName ?? ""}`.toLowerCase();
  if (/\bcodex\b/.test(combined)) return "codex";
  if (/\bclaude\b/.test(combined)) return "claude-code";
  if (/\b(?:antigravity|agy)\b/.test(combined)) return "antigravity";
  if (/\bopencode\b/.test(combined)) return "opencode";
  if (raw) {
    if (/Ask Codex to do anything|← for agents · \? for shortcuts/i.test(raw)) return "codex";
    if (/bypass permissions|shift\+tab to cycle|Update available!\s*Run:\s*mise upgrade claude/i.test(raw)) return "claude-code";
    if (/accept-edits\s*·\s*Gemini|Press up to edit queued messages/i.test(raw)) return "antigravity";
    if (/opencode\s+v?\d|ctrl\+p\s+commands|tab\s+switch agent/i.test(raw)) return "opencode";
  }
  if (app && !isInteractiveNonAgentProgram(app) && !isInteractiveNonAgentProgram(programName)) {
    return "generic";
  }
  return null;
}

/**
 * Extracts a human-readable program name from a Herdr terminal/program object.
 * @param {any} terminal
 * @returns {string}
 */
function terminalProgramName(terminal) {
  if (!terminal) return "";
  if (typeof terminal.program === "string") return terminal.program;
  if (terminal.program && typeof terminal.program === "object") {
    return String(terminal.program.id ?? terminal.program.name ?? "");
  }
  return "";
}

/**
 * Resolves the active space/tab's target terminal even when a non-terminal mod holds keyboard focus.
 * @param {any} focusedState
 * @param {any[]} spacesList
 * @param {any[]} panesList
 * @param {any[]} terminalsList
 * @param {any[]} agentsList
 */
export function resolveFocusedTerminalTarget(focusedState, spacesList, panesList, terminalsList, agentsList) {
  const sList = Array.isArray(spacesList) ? spacesList : [];
  const pList = Array.isArray(panesList) ? panesList : [];
  const tList = Array.isArray(terminalsList) ? terminalsList : [];
  const aList = Array.isArray(agentsList) ? agentsList : [];

  const activeSpace = sList.find(s => s?.active)
    ?? (focusedState?.space ? sList.find(s => s?.id === focusedState.space) : null)
    ?? null;
  const activeTab = (Array.isArray(activeSpace?.tabs) ? activeSpace.tabs.find(t => t?.active) : null)
    ?? (focusedState?.tab && Array.isArray(activeSpace?.tabs)
      ? activeSpace.tabs.find(t => t?.id === focusedState.tab)
      : null)
    ?? null;

  const tabId = activeTab?.id ?? focusedState?.tab ?? null;
  const tabPanes = tabId ? pList.filter(p => p?.tab === tabId) : [];
  const paneCount = tabPanes.length;

  let terminalAddr = focusedState?.terminal ?? null;
  if (!terminalAddr) {
    const pickedPane = tabPanes.find(p => p?.focused && p?.terminal)
      ?? tabPanes.find(p => p?.terminal)
      ?? null;
    terminalAddr = pickedPane?.terminal ?? null;
  }

  const term = terminalAddr
    ? (tList.find(t => t?.address === terminalAddr || t?.id === terminalAddr) ?? null)
    : null;
  const agent = terminalAddr
    ? (aList.find(a => a?.address === terminalAddr || a?.terminal === terminalAddr || a?.id === terminalAddr) ?? null)
    : (tabId ? (aList.find(a => a?.tab === tabId && !a?.parent) ?? null) : null);

  if (!terminalAddr && agent) {
    terminalAddr = agent.address ?? agent.terminal ?? agent.id ?? null;
  }

  const programName = terminalProgramName(term) || terminalProgramName(agent);
  const app = agent?.app ?? null;
  const adapterId = detectAgentAdapter(app, programName, "");
  const isNonAgent = isInteractiveNonAgentProgram(programName) && !agent;
  const isAgent = Boolean(adapterId && !isNonAgent);

  return {
    terminal: terminalAddr,
    spaceId: activeSpace?.id ?? focusedState?.space ?? null,
    tabId,
    paneCount,
    app,
    programName,
    status: agent?.status ?? term?.status ?? "idle",
    adapterId: adapterId ?? "generic",
    isAgent,
    label: ADAPTER_LABELS[adapterId ?? "generic"] ?? "Agent",
  };
}

/**
 * Closed state router deciding whether main-stack should display Raw TTY ("main") or Clean Reader ("reader").
 * @param {ReaderViewMode} preferredMode
 * @param {ReturnType<typeof resolveFocusedTerminalTarget>} target
 * @returns {{ stackChild: "main" | "reader"; reason: ViewRouteReason; canUseClean: boolean; adapterId: AgentAdapterId }}
 */
export function resolveDesktopView(preferredMode, target) {
  const mode = normalizeReaderMode(preferredMode);
  const canUseClean = Boolean(target?.terminal && target.isAgent && (target.paneCount ?? 0) <= 1);
  if (mode === "tty") {
    return { stackChild: "main", reason: "user_tty", canUseClean, adapterId: target?.adapterId ?? "generic" };
  }
  if (!target?.terminal) {
    return { stackChild: "main", reason: "no_terminal", canUseClean: false, adapterId: "generic" };
  }
  if ((target.paneCount ?? 0) > 1) {
    return { stackChild: "main", reason: "split_panes", canUseClean: false, adapterId: target.adapterId };
  }
  if (!target.isAgent) {
    return { stackChild: "main", reason: "interactive_tty", canUseClean: false, adapterId: "generic" };
  }
  return { stackChild: "reader", reason: "agent_clean", canUseClean: true, adapterId: target.adapterId };
}

function isRuleLine(line) {
  const t = line.trim();
  if (!t) return true;
  return t.length >= 3 && RULE_ONLY.test(t);
}

function inferToolTone(text) {
  const s = text.toLowerCase();
  if (/\b0\s+fail(?:s|ed|ures?)?\b|\b0\s+errors?\b/.test(s)) return "good";
  if (/\b(fail|failed|error|reject|rejected|crash|panic|denied|timeout)\b/.test(s)) return "bad";
  if (/\b(pass|passed|ok|landed|success|succeeded|clean)\b/.test(s)) return "good";
  return "neutral";
}

function isContinuation(line) {
  return /^\s{2,}\S/.test(line);
}

function normalizeMarkdownLine(rawLine) {
  const leadingSpaces = rawLine.match(/^(\s*)/)?.[1]?.length ?? 0;
  const trimmed = rawLine.trim();
  // Escape ~ before paths (e.g. ~/Work) so GFM markdown does not turn paired tildes into strikethrough.
  const escaped = trimmed.replace(/(^|[\s(])~(?=\/)/g, "$1\\~");
  const bullet = escaped.match(/^[•◦▪]\s+(.+)$/);
  if (bullet) {
    const indent = leadingSpaces >= 2 ? "  " : "";
    return `${indent}- ${bullet[1]}`;
  }
  return escaped;
}

function pushText(blocks, line) {
  const text = normalizeMarkdownLine(line);
  if (!text) return;
  const prev = blocks[blocks.length - 1];
  if (prev && prev.kind === "text") {
    const prevIsList = /^(?:\s*-\s|\d+\.\s)/.test(prev.text.split("\n").pop() ?? "");
    const nextIsList = /^(?:\s*-\s|\d+\.\s)/.test(text);
    prev.text = (prevIsList || nextIsList) ? `${prev.text}\n${text}` : `${prev.text} ${text}`;
    return;
  }
  blocks.push({ kind: "text", text });
}

function pushCode(blocks, line) {
  const prev = blocks[blocks.length - 1];
  if (prev && prev.kind === "code") {
    prev.lines.push(line);
    return;
  }
  blocks.push({ kind: "code", lines: [line] });
}

function cleanBoxTableRow(line) {
  const t = line.trim();
  if (/^[┌├└╭╰╞╠╚][─━═┬┼┴┐┤┘╮╯]+$/.test(t)) return null;
  if (!t.startsWith("│") || !t.endsWith("│")) return null;
  const cells = t.slice(1, -1).split("│").map(c => c.trim()).filter(Boolean);
  return cells.length ? cells.join(" · ") : null;
}

export const CodexTranscriptAdapter = {
  id: "codex",
  parse(raw) {
    const lines = stripAnsi(raw).split("\n");
    const blocks = [];
    let liveStatus = null;
    let skipFooterRun = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();
      if (!t) continue;
      if (/^\[hc\]\s+only its screen:/i.test(t)) continue;
      if (/^\+\s*Show details$/i.test(t) || t === "⋮") continue;

      const hc = consumeHcMessage(lines, i);
      if (hc) {
        blocks.push(hc.message);
        i = hc.endIndex;
        continue;
      }

      const workMatch = t.match(/^[•●]\s*Working\b(.*)$/i);
      if (workMatch) {
        let combined = `Working${workMatch[1] ?? ""}`;
        if (!combined.includes(")") && i + 1 < lines.length) {
          const next = lines[i + 1].trim();
          if (next && /interrupt|esc|\)/i.test(next)) {
            combined = `${combined} ${next}`;
            i++;
          }
        }
        const cleaned = combined
          .replace(/[•·]?\s*esc to interrupt/gi, "")
          .replace(/\(\s*\)/g, "")
          .replace(/\(\s*/g, "· ")
          .replace(/\s*\)/g, "")
          .replace(/\s+/g, " ")
          .trim();
        liveStatus = cleaned || "Working";
        skipFooterRun = true;
        continue;
      }

      if (
        /^⚠\s*weekly limit/i.test(t) ||
        /^⚠\s*\d+\s+warning/i.test(t) ||
        /^›\s*Ask Codex to do anything$/i.test(t) ||
        /^←\s*for agents\b/i.test(t) ||
        /^\?\s*for shortcuts\b/i.test(t) ||
        /^GPT-[\w.-]+/i.test(t) ||
        /^resets at\s+\d/i.test(t) ||
        /^\/\s*status$/i.test(t) ||
        /f2 to view$/i.test(t)
      ) {
        skipFooterRun = true;
        continue;
      }

      if (skipFooterRun) {
        if (/^(?:~\/|\/home\/|·\s|resets at|for shortcuts|to view|esc to interrupt)/i.test(t) || /weekly limit|\/status|for agents/i.test(t)) {
          continue;
        }
        skipFooterRun = false;
      }

      if (isRuleLine(line)) continue;

      const promptMatch = t.match(/^›\s+(.+)$/);
      if (promptMatch) {
        const parts = [promptMatch[1].trim()];
        while (i + 1 < lines.length && isContinuation(lines[i + 1])) {
          const cont = lines[i + 1].trim();
          if (!cont || /^[▸•└]/.test(cont)) break;
          parts.push(cont);
          i++;
        }
        blocks.push({ kind: "prompt", text: parts.join(" ") });
        continue;
      }

      const toolMatch = t.match(/^(?:[•●]\s*(Edited\b.*)|[▸►]\s*(.+))$/);
      if (toolMatch) {
        const summary = (toolMatch[1] ?? toolMatch[2] ?? "").trim();
        const details = [];
        while (i + 1 < lines.length) {
          const nt = lines[i + 1].trim();
          if (!nt) break;
          if (/^└\s+(.+)$/.test(nt)) {
            details.push(nt.replace(/^└\s+/, ""));
            i++;
            continue;
          }
          break;
        }
        const detail = details.length ? details.join("\n") : undefined;
        blocks.push({
          kind: "tool",
          summary,
          ...(detail ? { detail } : {}),
          tone: inferToolTone(detail ? `${summary} ${detail}` : summary),
        });
        continue;
      }

      if (NUMBERED_CODE.test(line) || DIFF_LINE.test(line)) {
        pushCode(blocks, line.trimEnd());
        continue;
      }

      if (/^└\s+(.+)$/.test(t)) {
        blocks.push({ kind: "tool", summary: t.replace(/^└\s+/, ""), tone: "neutral" });
        continue;
      }

      const bulletMatch = t.match(/^[•●]\s+(.+)$/);
      if (bulletMatch) {
        const parts = [bulletMatch[1].trim()];
        while (i + 1 < lines.length && isContinuation(lines[i + 1])) {
          const cont = lines[i + 1].trim();
          if (!cont || /^[▸•└›]/.test(cont) || NUMBERED_CODE.test(lines[i + 1])) break;
          parts.push(cont);
          i++;
        }
        blocks.push({ kind: "text", text: parts.join(" ") });
        continue;
      }

      if (i > 0 && !lines[i - 1].trim()) blocks.push({ kind: "text", text: normalizeMarkdownLine(line) });
      else pushText(blocks, line);
    }

    return { adapter: "codex", blocks, liveStatus };
  },
};

export const ClaudeTranscriptAdapter = {
  id: "claude-code",
  parse(raw) {
    const lines = stripAnsi(raw).split("\n");
    const blocks = [];
    let liveStatus = null;
    let inFence = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();

      if (t.startsWith("```")) {
        inFence = !inFence;
        continue;
      }
      if (inFence) {
        pushCode(blocks, line);
        continue;
      }
      if (!t) continue;

      if (
        isRuleLine(line) ||
        t === "❯" ||
        t === ">" ||
        /bypass permissions/i.test(t) ||
        /shift\+tab to cycle/i.test(t) ||
        /^Update available!\s*Run:/i.test(t) ||
        /^\(esc to interrupt\)$/i.test(t) ||
        /^\[hc\]\s+only its screen:/i.test(t)
      ) {
        continue;
      }

      const statusMatch = t.match(/^[✻✽✶✳*]\s+(.+)$/);
      if (statusMatch && /\b(cooked|brewed|cogitated|churned|baked|worked|done)\b/i.test(statusMatch[1])) {
        const text = statusMatch[1].replace(/[•·]?\s*esc to interrupt/gi, "").trim();
        blocks.push({ kind: "status", text, working: false });
        continue;
      }
      const hc = consumeHcMessage(lines, i);
      if (hc) {
        blocks.push(hc.message);
        i = hc.endIndex;
        continue;
      }
      const liveMatch = t.match(/^[✻✽✶✳]\s+(.+)$/);
      if (liveMatch) {
        liveStatus = liveMatch[1].replace(/[•·]?\s*esc to interrupt/gi, "").trim();
        continue;
      }

      if (/^[┌├└╭╰╞╠╚]/.test(t) && /[─━═]/.test(t)) continue;
      if (t.startsWith("│") && t.endsWith("│")) {
        const row = cleanBoxTableRow(line);
        if (row) blocks.push({ kind: "text", text: row });
        continue;
      }

      const promptMatch = t.match(/^[❯>]\s+(.+)$/);
      if (promptMatch) {
        const parts = [promptMatch[1].trim()];
        while (i + 1 < lines.length && isContinuation(lines[i + 1])) {
          const cont = lines[i + 1].trim();
          if (!cont || /^[●❯✻✽│]/.test(cont)) break;
          parts.push(cont);
          i++;
        }
        blocks.push({ kind: "prompt", text: parts.join(" ") });
        continue;
      }

      const callMatch = t.match(/^●\s+((?:Update|Bash|Read|Edit|Write|Glob|Grep|Search|Task|WebFetch|Fetch)\([^)]*\).*)$/);
      const summaryToolMatch = /^(?:Read|Ran|Edited|Updated|Searched)\s+\d+\s+(?:file|command|shell|match)/i.test(t);
      if (callMatch || summaryToolMatch) {
        const summary = (callMatch ? callMatch[1] : t).trim();
        const details = [];
        while (i + 1 < lines.length) {
          const nt = lines[i + 1].trim();
          if (nt.startsWith("⎿")) {
            details.push(nt.replace(/^⎿\s*/, "").trim());
            i++;
            continue;
          }
          break;
        }
        const detail = details.length ? details.join("\n") : undefined;
        blocks.push({
          kind: "tool",
          summary,
          ...(detail ? { detail } : {}),
          tone: inferToolTone(detail ? `${summary} ${detail}` : summary),
        });
        continue;
      }

      if (DIFF_LINE.test(line)) {
        pushCode(blocks, line.trimEnd());
        continue;
      }

      const bulletMatch = t.match(/^●\s+(.+)$/);
      if (bulletMatch) {
        const parts = [bulletMatch[1].trim()];
        while (i + 1 < lines.length && isContinuation(lines[i + 1])) {
          const next = lines[i + 1];
          const nt = next.trim();
          if (!nt || /^[●❯✻✽│\-\d+\.]/.test(nt) || DIFF_LINE.test(next)) break;
          parts.push(nt);
          i++;
        }
        blocks.push({ kind: "text", text: parts.join(" ") });
        continue;
      }

      if (i > 0 && !lines[i - 1].trim()) blocks.push({ kind: "text", text: normalizeMarkdownLine(line) });
      else pushText(blocks, line);
    }

    return { adapter: "claude-code", blocks, liveStatus };
  },
};

export const AgyTranscriptAdapter = {
  id: "antigravity",
  parse(raw) {
    const lines = stripAnsi(raw).split("\n");
    const blocks = [];
    let liveStatus = null;
    let inFence = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();
      if (t.startsWith("```")) {
        inFence = !inFence;
        continue;
      }
      if (inFence) {
        pushCode(blocks, line);
        continue;
      }
      if (!t) continue;

      if (
        isRuleLine(line) ||
        t === ">" ||
        /^\?\s*for shortcuts/i.test(t) ||
        /accept-edits\s*·\s*Gemini/i.test(t) ||
        /Press up to edit queued messages/i.test(t) ||
        /^└\s*Tip:\s*/i.test(t) ||
        /^●\s*\[\d{2}:\d{2}:\d{2}\].*timer running/i.test(t) ||
        /^\[hc\]\s+only its screen:/i.test(t)
      ) {
        continue;
      }

      const spinMatch = t.match(BRAILLE_SPINNER);
      if (spinMatch) {
        liveStatus = spinMatch[1].trim();
        continue;
      }

      const hc = consumeHcMessage(lines, i);
      if (hc) {
        blocks.push(hc.message);
        i = hc.endIndex;
        continue;
      }

      const promptMatch = t.match(/^>\s+(.+)$/);
      if (promptMatch) {
        const parts = [promptMatch[1].trim()];
        while (i + 1 < lines.length && isContinuation(lines[i + 1])) {
          const cont = lines[i + 1].trim();
          if (!cont || /^[○●▸>]/.test(cont)) break;
          parts.push(cont);
          i++;
        }
        blocks.push({ kind: "prompt", text: parts.join(" ") });
        continue;
      }

      // Thought / Tool lines: ▸ Thought for ..., ○ Thought for ..., ● Explored/Ran/Running/Edited ...
      const agyToolMatch = t.match(/^(?:[▸○]\s*(Thought for\b.*)|●\s*((?:Explored|Ran|Running|Edited|Editing|Read|Reading|Updated|Wrote|Writing|Searched|Searching|Checked|Checking)\b.*)|▸\s*(.+))$/);
      if (agyToolMatch) {
        const summary = (agyToolMatch[1] ?? agyToolMatch[2] ?? agyToolMatch[3] ?? "")
          .replace(/\s*\(ctrl\+o to expand\)\s*$/i, "")
          .replace(/\s*\(alt\+m to send immediately\)\s*$/i, "")
          .trim();
        blocks.push({ kind: "tool", summary, tone: inferToolTone(summary) });
        continue;
      }

      if (/^[└├]\s*[✓○●]/.test(t) || /^[✓○]\s+\S/.test(t)) continue;

      if (DIFF_LINE.test(line)) {
        pushCode(blocks, line.trimEnd());
        continue;
      }

      if (i > 0 && !lines[i - 1].trim()) blocks.push({ kind: "text", text: normalizeMarkdownLine(line) });
      else pushText(blocks, line);
    }

    return { adapter: "antigravity", blocks, liveStatus };
  },
};

export const OpenCodeTranscriptAdapter = {
  id: "opencode",
  parse(raw) {
    const rawLines = stripAnsi(raw).split("\n");
    const unwrappedLines = rawLines.map(l => l.replace(/^\s*[│┃]\s?/, "").replace(/\s?[│┃]\s*$/, ""));
    const blocks = [];
    let liveStatus = null;
    let inFence = false;

    for (let i = 0; i < unwrappedLines.length; i++) {
      const unwrapped = unwrappedLines[i];
      const t = unwrapped.trim();

      if (t.startsWith("```")) {
        inFence = !inFence;
        continue;
      }
      if (inFence) {
        pushCode(blocks, unwrapped);
        continue;
      }
      if (!t) continue;

      if (
        isRuleLine(unwrapped) ||
        t === ">" ||
        t === "❯" ||
        /ctrl\+p\s+commands/i.test(t) ||
        /tab\s+switch agent/i.test(t) ||
        /esc\s+(?:to\s+)?interrupt/i.test(t) ||
        /^opencode\s+v?\d/i.test(t) ||
        /^\[hc\]\s+only its screen:/i.test(t)
      ) {
        continue;
      }

      const spinMatch = t.match(BRAILLE_SPINNER);
      if (spinMatch) {
        liveStatus = spinMatch[1].trim();
        continue;
      }

      const hc = consumeHcMessage(unwrappedLines, i);
      if (hc) {
        blocks.push(hc.message);
        i = hc.endIndex;
        continue;
      }

      const promptMatch = t.match(/^[>❯]\s+(.+)$/);
      if (promptMatch) {
        blocks.push({ kind: "prompt", text: promptMatch[1].trim() });
        continue;
      }

      const toolMatch = t.match(/^(?:[▸►⚙]\s*(.+)|((?:Tool|Bash|Read|Edit|Write|Glob|Grep)\b[:(].*))$/);
      if (toolMatch) {
        const summary = (toolMatch[1] ?? toolMatch[2] ?? "").trim();
        blocks.push({ kind: "tool", summary, tone: inferToolTone(summary) });
        continue;
      }

      if (DIFF_LINE.test(unwrapped)) {
        pushCode(blocks, unwrapped.trimEnd());
        continue;
      }

      if (i > 0 && !unwrappedLines[i - 1].trim()) blocks.push({ kind: "text", text: normalizeMarkdownLine(unwrapped) });
      else pushText(blocks, unwrapped);
    }

    return { adapter: "opencode", blocks, liveStatus };
  },
};

export const GenericTranscriptAdapter = {
  id: "generic",
  parse(raw) {
    const lines = stripAnsi(raw).split("\n");
    const blocks = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();
      if (!t || isRuleLine(line) || /^\[hc\]\s+only its screen:/i.test(t)) continue;
      const hc = consumeHcMessage(lines, i);
      if (hc) {
        blocks.push(hc.message);
        i = hc.endIndex;
        continue;
      }
      if (DIFF_LINE.test(line)) {
        pushCode(blocks, line.trimEnd());
      } else if (i > 0 && !lines[i - 1].trim()) {
        blocks.push({ kind: "text", text: normalizeMarkdownLine(line) });
      } else {
        pushText(blocks, line);
      }
    }
    return { adapter: "generic", blocks, liveStatus: null };
  },
};

const ADAPTERS = {
  codex: CodexTranscriptAdapter,
  "claude-code": ClaudeTranscriptAdapter,
  antigravity: AgyTranscriptAdapter,
  opencode: OpenCodeTranscriptAdapter,
  generic: GenericTranscriptAdapter,
};

/**
 * Parses raw terminal text using the selected CLI adapter (auto-detecting if generic matches known chrome).
 * @param {AgentAdapterId} adapterId
 * @param {string} raw
 */
export function parseTranscript(adapterId, raw) {
  const effective = adapterId === "generic" ? (detectAgentAdapter(null, null, raw) ?? "generic") : adapterId;
  const adapter = ADAPTERS[effective] ?? GenericTranscriptAdapter;
  return adapter.parse(raw);
}
