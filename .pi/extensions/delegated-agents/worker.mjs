// One detached holder per delegate; all callers (including after a Pi reload)
// see the same RPC events, metadata and command queue on disk.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dialogMethods, preview, readJson, scan, textOf, writeJson } from "./state.mjs";

const dir = process.argv[2];
const metaFile = path.join(dir, "meta.json");
const cmdsDir = path.join(dir, "cmds");
const meta = readJson(metaFile);
const out = fs.openSync(path.join(dir, "out.jsonl"), "a", 0o600);
const err = fs.openSync(path.join(dir, "err.log"), "a", 0o600);
const env = { ...process.env };
for (const key of ["PI_SESSION_FILE", "PI_SESSION_ID", "PI_SESSION_PATH", "PI_SESSION_DIR"]) delete env[key];
const [command, ...prefix] = meta.invocation;
const child = spawn(command, [...prefix, ...meta.piArgs], { cwd: meta.cwd, env, stdio: ["pipe", "pipe", "pipe"] });

let dirty = true;
let lineBuffer = "";
let stderr = "";
let closeAs;
let exitTimer;
let hardExitTimer;
let statsTimer;
let dialogTimer;
let runError;
let aborted = false;
let maintenance = false;
let childrenClearAt;
const prompts = new Map();
meta.holderPid = process.pid;
meta.pid = child.pid;
meta.startedAt = Date.now();
meta.acks = {};
meta.usageByModel = [];

function flush() {
  if (!dirty) return;
  writeJson(metaFile, meta);
  dirty = false;
}

function send(data) {
  if (child.stdin.writable) child.stdin.write(JSON.stringify(data) + "\n");
}

function closeAsStatus(status, force = false) {
  if (closeAs) return;
  closeAs = status;
  meta.phase = "stopping";
  clearTimeout(statsTimer);
  child.stdin.end();
  if (force) child.kill("SIGTERM");
  exitTimer = setTimeout(() => child.kill("SIGTERM"), 3000).unref();
  hardExitTimer = setTimeout(() => child.kill("SIGKILL"), 6000).unref();
  dirty = true;
  flush();
}

function releaseLock() {
  if (!meta.resumeLock) return;
  try { if (fs.readFileSync(meta.resumeLock, "utf8") === meta.id) fs.unlinkSync(meta.resumeLock); }
  catch { /* there is nothing to release */ }
}

function ack(id, data) {
  meta.acks[id] = data;
  const keys = Object.keys(meta.acks);
  if (keys.length > 100) delete meta.acks[keys[0]];
  dirty = true;
}

function prompt(id, payload) {
  prompts.set(id, meta.settledCount ?? 0);
  send({ id, type: "prompt", ...payload });
}

function clearDialog() {
  meta.pendingUi = false;
  clearTimeout(dialogTimer);
}

function finishIfIdle() {
  if (closeAs || meta.phase !== "idle" || prompts.size || !meta.ready) return;
  if (!meta.exitWhenIdle) {
    send({ id: "stats", type: "get_session_stats" });
    return;
  }
  if (statsTimer) return;
  send({ id: "final-stats", type: "get_session_stats" });
  // Allow stats/queued commands to arrive before shutting down, but do not
  // keep an idle child alive indefinitely if the stats request fails.
  statsTimer = setTimeout(finishAfterStats, 600).unref();
}

function finishAfterStats() {
  clearTimeout(statsTimer);
  statsTimer = undefined;
  drainCommands();
  if (meta.phase !== "idle" || prompts.size) return;
  // Keep the caller alive until its extension has delivered all background
  // completions. The grace period lets an RPC-triggered turn start afterward.
  const children = scan(path.dirname(dir)).filter((child) => child.ownerId === meta.sessionId && child.notify);
  if (!children.length) return closeAsStatus(meta.lastRunStatus ?? "done");
  const pending = children.some((child) => !fs.existsSync(path.join(child.dir, "completion-notified")));
  if (pending) childrenClearAt = undefined;
  else childrenClearAt ??= Date.now();
  if (pending || Date.now() - childrenClearAt < 1500) {
    statsTimer = setTimeout(finishAfterStats, 200).unref();
    return;
  }
  closeAsStatus(meta.lastRunStatus ?? "done");
}

function handleResponse(ev) {
  if (closeAs) return;
  if (ev.id === "handshake") {
    if (!ev.success || !ev.data?.sessionId) {
      meta.error = ev.error ?? "Invalid RPC handshake";
      closeAsStatus("failed", true);
      return;
    }
    const { sessionId, sessionFile, sessionName, model, thinkingLevel } = ev.data;
    meta.sessionId = sessionId;
    meta.sessionFile = meta.ephemeral ? undefined : sessionFile;
    meta.sessionName = sessionName;
    meta.model = model && `${model.provider}/${model.id}`;
    meta.thinking = thinkingLevel ?? meta.thinking;
    meta.status = "running";
    meta.phase = "prompting";
    clearTimeout(handshakeTimer);
    prompt("initial", { message: meta.initialPrompt });
    delete meta.initialPrompt;
    return;
  }
  if (ev.id === "stats" || ev.id === "final-stats") {
    if (ev.success) meta.stats = ev.data;
    if (ev.id === "final-stats") finishAfterStats();
    return;
  }
  if (!prompts.has(ev.id)) return;
  const settledBefore = prompts.get(ev.id);
  prompts.delete(ev.id);
  if (ev.id === "initial") {
    if (!ev.success) {
      meta.error = ev.error ?? "Initial prompt rejected";
      closeAsStatus("failed", true);
      return;
    }
    meta.ready = true;
    if (ev.data?.disposition === "handled" && meta.phase === "prompting") {
      meta.phase = "idle";
      meta.lastSettledAt = Date.now();
    }
  } else {
    if (ev.data?.disposition === "started" && meta.phase === "idle" && (meta.settledCount ?? 0) === settledBefore) {
      meta.phase = "prompting";
    }
    ack(ev.id, { success: ev.success, error: ev.error, disposition: ev.data?.disposition, settledBefore });
  }
  finishIfIdle();
}

function recordAssistant(m) {
  meta.turns = (meta.turns ?? 0) + 1;
  meta.streamingText = undefined;
  if (!maintenance) {
    runError = m.stopReason === "error" ? m.errorMessage || "Model returned an error" : undefined;
    aborted = m.stopReason === "aborted";
    const text = textOf(m);
    if (text) meta.lastAssistantText = text;
  }
  if (!m.usage) return;
  meta.cost = (meta.cost ?? 0) + (m.usage.cost?.total ?? 0);
  meta.totalTokens = (meta.totalTokens ?? 0) + (m.usage.totalTokens ?? 0);
  let item = meta.usageByModel.find((r) => r.provider === m.provider && r.model === m.model);
  if (!item) {
    item = { provider: m.provider, model: m.model, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    meta.usageByModel.push(item);
  }
  for (const k of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) item.usage[k] += m.usage[k] ?? 0;
  for (const k of ["input", "output", "cacheRead", "cacheWrite", "total"]) item.usage.cost[k] += m.usage.cost?.[k] ?? 0;
}

function handleEvent(ev) {
  dirty = true;
  switch (ev.type) {
    case "response": return handleResponse(ev);
    case "agent_start":
      meta.phase = "streaming";
      meta.runs = (meta.runs ?? 0) + 1;
      meta.stats = undefined;
      meta.error = undefined;
      break;
    case "agent_settled":
      clearDialog();
      if (closeAs) break;
      meta.phase = "idle";
      meta.lastSettledAt = Date.now();
      meta.settledCount = (meta.settledCount ?? 0) + 1;
      meta.lastRunStatus = ev.aborted || aborted ? "aborted" : runError ? "failed" : "done";
      meta.error = runError;
      drainCommands(); // last chance to accept a follow-up racing with settle
      finishIfIdle();
      break;
    case "message_update": {
      const update = ev.assistantMessageEvent;
      if (!maintenance && update?.type === "text_delta") meta.streamingText = ((meta.streamingText ?? "") + update.delta).slice(-200);
      break;
    }
    case "message_end":
      if (ev.message?.role === "user") {
        maintenance = false;
        runError = undefined;
        aborted = false;
      }
      if (ev.message?.role === "custom" && ev.message.customType === "named-agent-expertise-update") maintenance = true;
      if (ev.message?.role === "assistant") recordAssistant(ev.message);
      break;
    case "tool_execution_start":
      meta.toolCalls = (meta.toolCalls ?? 0) + 1;
      meta.lastTool = ev.toolName;
      break;
    case "tool_execution_end":
      if (ev.isError) meta.lastToolError = preview(textOf(ev.result), 300);
      break;
    case "extension_ui_request":
      if (dialogMethods.has(ev.method)) {
        clearDialog();
        meta.lastUiRequest = { id: ev.id, method: ev.method, title: ev.title ?? ev.message, options: ev.options };
        meta.pendingUi = true;
        if (ev.timeout != null) {
          dialogTimer = setTimeout(() => { clearDialog(); dirty = true; }, ev.timeout).unref();
        }
      }
      break;
    case "auto_retry_start":
      meta.lastNotice = `Retry ${ev.attempt}/${ev.maxAttempts}: ${preview(ev.errorMessage, 160)}`;
      break;
    case "compaction_start":
      meta.lastNotice = `Compaction (${ev.reason})`;
      break;
    case "extension_error":
      meta.lastError = preview(ev.error, 300);
      break;
  }
}

function drainCommands() {
  for (const file of fs.readdirSync(cmdsDir).filter((f) => f.endsWith(".json")).sort()) {
    const target = path.join(cmdsDir, file);
    const cmd = readJson(target);
    if (!cmd) continue;
    const id = cmd.id;
    const payload = cmd.payload ?? {};
    if (cmd.action === "prompt" && (!meta.ready || closeAs)) continue;
    if (cmd.action === "respond" && closeAs) continue;
    fs.unlinkSync(target);
    if (cmd.action === "kill") {
      closeAsStatus("killed", true);
      break;
    }
    if (cmd.action === "prompt") prompt(id, payload);
    if (cmd.action === "respond") {
      const success = meta.pendingUi && meta.lastUiRequest?.id === payload.id;
      if (success) {
        clearDialog();
        send(payload);
      }
      ack(id, { success });
    }
  }
}

child.stdin.on("error", (error) => {
  if (!closeAs && error.code !== "EPIPE") meta.lastError = error.message;
});
child.stdout.setEncoding("utf8").on("data", (text) => {
  fs.writeSync(out, text);
  const lines = (lineBuffer + text).split("\n");
  lineBuffer = lines.pop();
  for (const line of lines) {
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    handleEvent(ev);
  }
  if (meta.phase === "idle" || meta.phase === "stopping") flush();
});
child.stderr.setEncoding("utf8").on("data", (text) => {
  fs.writeSync(err, text);
  stderr = (stderr + text).slice(-2000);
});
child.on("error", (error) => { meta.error = error.message; closeAs = "failed"; });
child.on("close", (code, signal) => {
  clearInterval(ticker);
  for (const timer of [handshakeTimer, statsTimer, exitTimer, hardExitTimer]) clearTimeout(timer);
  clearDialog();
  meta.status = closeAs ?? "failed";
  meta.phase = "dead";
  meta.endedAt = Date.now();
  meta.exitCode = code;
  meta.signal = signal;
  if (!closeAs) meta.error ??= `Pi exited unexpectedly (${signal ?? code})${stderr ? `: ${stderr.trim()}` : ""}`;
  dirty = true;
  // Release the lock before publishing terminal status: it is now safe to resume.
  releaseLock();
  flush();
  fs.closeSync(out);
  fs.closeSync(err);
});
process.on("SIGTERM", () => closeAsStatus("killed", true));
process.on("SIGINT", () => closeAsStatus("killed", true));
const ticker = setInterval(() => { drainCommands(); flush(); }, 100).unref();
const handshakeTimer = setTimeout(() => {
  meta.error = "RPC handshake timed out";
  closeAsStatus("failed", true);
}, 25_000).unref();
flush();
send({ id: "handshake", type: "get_state" });
