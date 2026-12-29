// @ts-nocheck
// Dao Nebula Memory · OpenCode 自动记忆插件（低消耗）
//
// - 自动捕获：会话空闲 / 压缩 / 删除时，把本地收集的对话缓冲交给 `dn capture`；
//   规则抽取显式约定（"记住/以后都/约定/decided..."）+ 生成/更新会话摘要（episode），
//   全程不调用 LLM，不把整段对话落盘。
// - 自动召回：每次用户 prompt 触发一次本地 `dn recall`（FTS/规则，不调用 LLM）；
//   只有命中时才在下一个 system context 注入一小段（默认 ≤240 tokens，≤3 条），
//   并排除本会话已注入过的记录。
// - 自动整理：捕获有变化后按冷却时间（默认 5 分钟）触发 `dn consolidate --quiet --scope project`；
//   LLM 来源遵循 ~/.dao-nebula/config.json 的 llmMode（默认 agent：运行时只读复用当前 Agent 模型与凭据，不落盘）。
//   周期性的闲时整理仍由 `dn scheduler install` 负责。
// - 管理页不在这里启动：只能在终端执行 `dn ui` 时临时运行。
//
// 事件与 hook 负载以 OpenCode V2 为准（event.data / event.prompt.text），
// 同时保留 V1 的 event.properties / event.parts 兼容分支。
import { Plugin } from "@opencode/plugin";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEBUG = process.env.DAO_NEBULA_AUTO_DEBUG === "1";
const AUTO_CAPTURE = process.env.DAO_NEBULA_AUTO_CAPTURE !== "0";
const AUTO_RECALL = process.env.DAO_NEBULA_AUTO_RECALL !== "0";
const RECALL_BUDGET = intEnv("DAO_NEBULA_RECALL_BUDGET", 240);
const RECALL_LIMIT = intEnv("DAO_NEBULA_RECALL_LIMIT", 3);
const ORGANIZE_MINUTES = intEnv("DAO_NEBULA_AUTO_CONSOLIDATE_MINUTES", 5);
const CAPTURE_DEBOUNCE_MS = 600;

function intEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function debug(...args) {
  if (DEBUG) console.error("[dao-nebula]", ...args);
}

let runtime = readRuntime();

function runtimeConfigPath() {
  const dir = process.env.DAO_NEBULA_GLOBAL_DIR || path.join(os.homedir(), ".dao-nebula");
  return path.join(dir, "opencode-plugin.json");
}

function readRuntime() {
  try {
    const parsed = JSON.parse(fs.readFileSync(runtimeConfigPath(), "utf8"));
    return {
      node: process.env.DAO_NEBULA_OPENCODE_NODE || parsed.node,
      cli: process.env.DAO_NEBULA_OPENCODE_CLI || parsed.cli,
    };
  } catch {
    return {};
  }
}

let warnedMissing = false;
function resolveCli() {
  if (!runtime.cli || !fs.existsSync(runtime.cli)) runtime = readRuntime();
  if (!runtime.node || !runtime.cli || !fs.existsSync(runtime.cli)) {
    if (!warnedMissing) {
      warnedMissing = true;
      console.error("[dao-nebula] 未找到自动记忆运行时配置；请先执行 dn plugin install（或设置 DAO_NEBULA_OPENCODE_NODE / DAO_NEBULA_OPENCODE_CLI）。");
    }
    return null;
  }
  return runtime;
}

function runCli(args, input, cwd, timeoutMs = 8000) {
  const rt = resolveCli();
  if (!rt) return Promise.resolve({ ok: false, stdout: "", stderr: "runtime-missing" });
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(rt.node, ["--disable-warning=ExperimentalWarning", rt.cli, ...args], {
        cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
        env: { ...process.env, DAO_NEBULA_AUTO: "1" },
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ ok: false, stdout: "", stderr: String(err) });
      return;
    }
    let out = "";
    let err = "";
    let done = false;
    let timer;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      finish({ ok: false, stdout: out, stderr: "timeout" });
    }, timeoutMs);
    child.stdout.on("data", (d) => { if (out.length < 200000) out += d.toString(); });
    child.stderr.on("data", (d) => { if (err.length < 4000) err += d.toString(); });
    child.on("error", (e) => finish({ ok: false, stdout: out, stderr: String(e) }));
    child.on("close", (code) => finish({ ok: code === 0, stdout: out, stderr: err }));
    try {
      if (input !== undefined) child.stdin.end(input);
      else child.stdin.end();
    } catch {}
  });
}

// ─────────────────────────── project target ───────────────────────────

function expandHome(p) {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Walk up from a file or directory until a `.git` marker is found. */
function findGitRoot(input) {
  try {
    let cur = path.resolve(expandHome(input));
    for (;;) {
      if (fs.existsSync(path.join(cur, ".git"))) return cur;
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      cur = parent;
    }
  } catch {
    return null;
  }
}

function pathTokens(text) {
  const out = [];
  if (typeof text !== "string") return out;
  for (const raw of text.split(/[\s"'`,;()[\]{}<>|&]+/)) {
    if (!raw) continue;
    let token = raw;
    const eq = token.lastIndexOf("=");
    if (eq > 0 && !token.startsWith("/") && !token.startsWith("~/")) token = token.slice(eq + 1);
    if (!token.startsWith("/") && !token.startsWith("~/")) continue;
    out.push(token);
  }
  return out;
}

function notePathHint(st, token) {
  if (!st || !token) return;
  const root = findGitRoot(token);
  if (!root) return;
  const prev = st.repoHints.get(root);
  st.repoHints.set(root, { count: (prev ? prev.count : 0) + 1, last: Date.now() });
}

const SKIP_HINT_KEYS = new Set(["content", "oldString", "newString", "patch", "patchText", "prompt", "text"]);
const PATH_KEYS = new Set(["filePath", "file_path", "path", "file", "workdir", "cwd", "directory", "root", "command", "cmd"]);

/**
 * Collect likely git repositories from tool inputs (edits, reads, shell cwd).
 * Used only when the session itself runs in a non-git directory such as $HOME.
 */
function collectPathHints(st, value, key = "", depth = 0) {
  if (!st || value == null || depth > 5) return;
  if (typeof value === "string") {
    if (SKIP_HINT_KEYS.has(key)) return;
    const tokens = pathTokens(value);
    if (!tokens.length) return;
    if (key === "command" || key === "cmd" || PATH_KEYS.has(key)) {
      for (const token of tokens) notePathHint(st, token);
      return;
    }
    const trimmed = value.trim();
    for (const token of tokens) {
      if (token === trimmed) notePathHint(st, token);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPathHints(st, item, key, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) collectPathHints(st, v, k, depth + 1);
  }
}

let projectCwd = process.cwd();

function resolveProjectCwd(st) {
  const override = process.env.DAO_NEBULA_AUTO_CWD;
  if (override && fs.existsSync(expandHome(override))) return path.resolve(expandHome(override));
  const locationRepo = findGitRoot(projectCwd);
  if (locationRepo) return locationRepo;
  if (st && st.repoHints.size) {
    let best = null;
    for (const [dir, info] of st.repoHints) {
      if (!best || info.count > best.info.count || (info.count === best.info.count && info.last > best.info.last)) {
        best = { dir, info };
      }
    }
    if (best) return best.dir;
  }
  return projectCwd;
}

// ─────────────────────────── session state ───────────────────────────

const sessions = new Map();
let orderCounter = 0;
let lastOrganizeAt = 0;
let activeSessionId = null;

function newState(id) {
  return {
    id,
    title: undefined,
    userPrompts: [],
    roles: new Map(),
    assistant: new Map(), // messageID -> { order, parts: Map<partId, text> }
    repoHints: new Map(), // git root -> { count, last }
    pendingRecall: undefined,
    injectedIds: new Set(),
    version: 0,
    capturedVersion: 0,
    captureTimer: undefined,
  };
}

function getState(sid) {
  if (!sid) return null;
  let st = sessions.get(sid);
  if (!st) {
    st = newState(sid);
    sessions.set(sid, st);
  }
  return st;
}

function promptText(event) {
  if (!event) return "";
  if (event.prompt && typeof event.prompt.text === "string") return event.prompt.text.trim();
  if (typeof event.prompt === "string") return event.prompt.trim();
  const parts = Array.isArray(event.parts) ? event.parts : [];
  return parts
    .filter((p) => p && p.type === "text" && !p.synthetic && !p.ignored)
    .map((p) => p.text || "")
    .join("\n")
    .trim();
}

function snapshotMessages(st) {
  const users = st.userPrompts
    .filter((t) => typeof t === "string" && t.trim())
    .slice(-6)
    .map((text) => ({ role: "user", text: text.slice(0, 1200) }));
  const assistants = [];
  for (const [mid, entry] of st.assistant) {
    const text = [...entry.parts.entries()]
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([, t]) => t)
      .filter(Boolean)
      .join("\n")
      .trim();
    if (text.length < 20) continue;
    assistants.push({ order: entry.order, text: text.slice(0, 1600) });
  }
  assistants.sort((a, b) => a.order - b.order);
  const assistantMsgs = assistants.slice(-5).map((m) => ({ role: "assistant", text: m.text }));
  return [...users, ...assistantMsgs];
}

async function captureNow(sid, reason) {
  const st = sessions.get(sid);
  if (!st || !AUTO_CAPTURE) return;
  if (st.version === st.capturedVersion) return;
  const snapshotVersion = st.version;
  const messages = snapshotMessages(st);
  if (!messages.length) {
    st.capturedVersion = snapshotVersion;
    return;
  }
  const cwd = resolveProjectCwd(st);
  const payload = JSON.stringify({ sessionId: sid, title: st.title, messages });
  const res = await runCli(["capture", "--stdin", "--json"], payload, cwd, 15000);
  if (!res.ok) {
    debug(`capture failed (${reason}):`, res.stderr.slice(0, 200));
    return;
  }
  const current = sessions.get(sid);
  if (current) current.capturedVersion = Math.max(current.capturedVersion, snapshotVersion);
  let changed = false;
  try {
    const report = JSON.parse(res.stdout);
    changed = Boolean(report && report.changed);
    debug(`captured (${reason}) in ${cwd}:`, report.added?.length ?? 0, "new, digest", report.digest?.action);
  } catch {
    changed = true;
  }
  if (changed && Date.now() - lastOrganizeAt > ORGANIZE_MINUTES * 60_000) {
    lastOrganizeAt = Date.now();
    const org = await runCli(["consolidate", "--quiet", "--scope", "project"], undefined, cwd, 90000);
    if (!org.ok) debug("consolidate failed:", org.stderr.slice(0, 200));
  }
}

function scheduleCapture(sid, reason, delay = CAPTURE_DEBOUNCE_MS) {
  const st = getState(sid);
  if (!st || !AUTO_CAPTURE || st.version === st.capturedVersion) return;
  if (st.captureTimer) clearTimeout(st.captureTimer);
  st.captureTimer = setTimeout(() => {
    st.captureTimer = undefined;
    void captureNow(sid, reason);
  }, delay);
}

function clearState(sid) {
  const st = sessions.get(sid);
  if (st?.captureTimer) clearTimeout(st.captureTimer);
  sessions.delete(sid);
}

function recordAssistantText(st, mid, pid, text) {
  const clean = typeof text === "string" ? text.trim() : "";
  if (!st || !clean) return;
  let entry = st.assistant.get(mid);
  if (!entry) {
    entry = { order: orderCounter++, parts: new Map() };
    st.assistant.set(mid, entry);
  }
  if (entry.parts.get(pid) !== clean) {
    entry.parts.set(pid, clean);
    st.version++;
  }
}

export default Plugin.define({
  id: "dao-nebula-memory",
  async setup(ctx) {
    projectCwd =
      (ctx.location && (ctx.location.directory || (ctx.location.project && ctx.location.project.directory) || ctx.location.worktree)) ||
      process.cwd();
    const controller = new AbortController();

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          try {
            const type = event.type;
            // OpenCode V2 的负载在 event.data；保留 event.properties 兼容旧事件。
            const data = (event && (event.data || event.properties)) || {};

            if (type === "session.created") {
              const info = data.info || {};
              const sid = data.sessionID || data.sessionId || info.id;
              if (!sid) continue;
              clearState(sid);
              const st = newState(sid);
              const title = typeof data.title === "string" ? data.title : typeof info.title === "string" ? info.title : undefined;
              st.title = title;
              sessions.set(sid, st);
              activeSessionId = sid;
              continue;
            }

            if (type === "session.renamed") {
              const sid = data.sessionID || activeSessionId;
              const st = sid ? getState(sid) : null;
              if (!st) continue;
              if (typeof data.title === "string" && data.title.trim() && data.title.trim() !== st.title) {
                st.title = data.title.trim();
                st.version++;
              }
              continue;
            }

            if (type === "session.updated") {
              const info = data.info || {};
              const sid = info.id || data.sessionID || activeSessionId;
              const st = sid ? getState(sid) : null;
              if (!st) continue;
              if (typeof info.title === "string" && info.title.trim() && info.title.trim() !== st.title) {
                st.title = info.title.trim();
                st.version++;
              }
              continue;
            }

            if (type === "session.tool.called") {
              const sid = data.sessionID || activeSessionId;
              const st = sid ? getState(sid) : null;
              if (st) collectPathHints(st, data.input);
              continue;
            }

            if (type === "session.status") {
              const status = data.status || {};
              const sid = data.sessionID || activeSessionId;
              if (sid && status.type === "idle") scheduleCapture(sid, "idle");
              continue;
            }

            if (type === "session.idle") {
              const sid = data.sessionID || activeSessionId;
              if (sid) scheduleCapture(sid, "idle");
              continue;
            }

            if (type === "session.execution.succeeded" || type === "session.execution.failed" || type === "session.execution.interrupted") {
              const sid = data.sessionID || activeSessionId;
              if (sid) scheduleCapture(sid, "idle");
              continue;
            }

            if (type === "session.compacted" || type === "session.compaction.ended" || type === "session.compaction.failed") {
              const sid = data.sessionID || activeSessionId;
              if (sid) scheduleCapture(sid, "compacted", 50);
              continue;
            }

            if (type === "session.deleted") {
              const info = data.info || {};
              const sid = info.id || data.sessionID || activeSessionId;
              if (!sid) continue;
              const st = sessions.get(sid);
              if (st) {
                if (st.captureTimer) clearTimeout(st.captureTimer);
                st.captureTimer = undefined;
                await captureNow(sid, "deleted");
              }
              clearState(sid);
              if (sid === activeSessionId) activeSessionId = null;
              continue;
            }

            if (type === "session.text.ended") {
              const sid = data.sessionID || activeSessionId;
              const st = sid ? getState(sid) : null;
              if (!st) continue;
              const mid = String(data.assistantMessageID || data.messageID || "assistant");
              const pid = String(data.ordinal ?? "text");
              recordAssistantText(st, mid, pid, data.text);
              continue;
            }

            if (type === "message.updated") {
              const info = data.info || {};
              const sid = info.sessionID || data.sessionID || activeSessionId;
              const st = getState(sid);
              if (!st || !info.id || !info.role) continue;
              st.roles.set(info.id, info.role);
              continue;
            }

            if (type === "message.part.updated") {
              const part = data.part || {};
              const sid = part.sessionID || data.sessionID || activeSessionId;
              const st = getState(sid);
              if (!st) continue;
              if (part.type !== "text" || part.synthetic || part.ignored) continue;
              const role = st.roles.get(part.messageID) || part.role;
              if (role !== "assistant") continue;
              recordAssistantText(st, String(part.messageID || "assistant"), String(part.id || "text"), part.text);
            }
          } catch (err) {
            debug("event handler error:", err && err.message ? err.message : String(err));
          }
        }
      } catch (err) {
        if (err && err.name !== "AbortError") debug("subscription ended:", err.message || String(err));
      }
    })();

    // 用户 prompt：记录用于自动捕获，并本地召回相关记忆（无 LLM 调用）。
    await ctx.session.hook("prompt", async (event) => {
      const sid = (event && (event.sessionID || (event.prompt && event.prompt.sessionID))) || activeSessionId;
      const st = getState(sid);
      if (!st) return;
      const text = promptText(event);
      if (!text) return;
      if (st.userPrompts[st.userPrompts.length - 1] !== text) {
        st.userPrompts.push(text);
        if (st.userPrompts.length > 8) st.userPrompts.shift();
        st.version++;
      }
      if (!AUTO_RECALL) return;
      const args = [
        "recall",
        "--budget",
        String(RECALL_BUDGET),
        "--limit",
        String(RECALL_LIMIT),
      ];
      if (st.injectedIds.size) args.push("--exclude", [...st.injectedIds].join(","));
      args.push("--json", "--", text);
      const res = await runCli(args, undefined, resolveProjectCwd(st), 6000);
      if (!res.ok) {
        debug("recall failed:", res.stderr.slice(0, 200));
        st.pendingRecall = undefined;
        return;
      }
      try {
        const parsed = JSON.parse(res.stdout);
        if (parsed && typeof parsed.text === "string" && Array.isArray(parsed.ids) && parsed.ids.length) {
          st.pendingRecall = { text: parsed.text, ids: parsed.ids };
        } else {
          st.pendingRecall = undefined;
        }
      } catch {
        st.pendingRecall = undefined;
      }
    });

    // 仅当有相关命中时才注入一小段 recall 文本；注入后清空，避免每个模型步骤重复消耗 token。
    await ctx.session.hook("context", async (event) => {
      const sid = event.sessionID || activeSessionId;
      const st = sid ? sessions.get(sid) : null;
      if (!st || !st.pendingRecall) return;
      const { text, ids } = st.pendingRecall;
      st.pendingRecall = undefined;
      if (Array.isArray(event.system)) event.system.push({ type: "text", text });
      for (const id of ids || []) st.injectedIds.add(id);
    });

    return () => {
      controller.abort();
      for (const st of sessions.values()) if (st.captureTimer) clearTimeout(st.captureTimer);
      sessions.clear();
    };
  },
});
