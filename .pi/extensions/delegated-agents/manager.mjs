import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { canonical, clip, currentMeta, idPattern, inProject, newId, preview, readJson, scan, stateDir, terminal, textOf, writeJson } from "./state.mjs";

const worker = fileURLToPath(new URL("./worker.mjs", import.meta.url));
const config = fileURLToPath(new URL("./config.json", import.meta.url));
const START_TIMEOUT = 30_000;

function requireText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required`);
  return value;
}

function checkedId(id) {
  if (typeof id !== "string" || !idPattern.test(id)) throw new Error("Use a delegate ID of 1–64 letters, digits, underscores or hyphens, starting with a letter or digit");
  return id;
}

function resolveFile(cwd, file) {
  return canonical(path.resolve(cwd, requireText(file, "file").replace(/^@/, "")));
}

export function snapshot(m) {
  return {
    id: m.id, status: m.status, phase: m.phase, agent: m.agent, name: m.sessionName ?? m.name,
    cwd: m.cwd, task: m.task, pid: m.pid, sessionId: m.sessionId, sessionFile: m.sessionFile,
    model: m.model, thinking: m.thinking, resumedFrom: m.resumedFrom, runs: m.runs ?? 0,
    turns: m.turns ?? 0, toolCalls: m.toolCalls ?? 0, lastTool: m.lastTool,
    runtimeSeconds: Math.round(((m.endedAt ?? Date.now()) - (m.startedAt ?? m.createdAt)) / 100) / 10,
    cost: m.stats?.cost ?? m.cost, totalTokens: m.stats?.tokens?.total ?? m.totalTokens,
    contextUsagePercent: m.stats?.contextUsage?.percent,
    lastReply: preview(m.lastAssistantText, 240) || undefined,
    pendingUi: !terminal(m) && m.pendingUi === true ? m.lastUiRequest : undefined,
    lastNotice: m.lastNotice, error: m.error ?? m.lastError, lastToolError: m.lastToolError,
    logs: m.dir, keepAlive: m.exitWhenIdle === false,
  };
}

export function piInvocation() {
  const script = process.argv[1];
  return script && fs.existsSync(script) && !script.startsWith("/$bunfs/")
    ? [process.execPath, script]
    : ["pi"];
}

export class DelegateManager {
  constructor({ cwd, root = stateDir(), model, thinking, trusted = false, sessionFile, sessionId, invocation = ["pi"] }) {
    this.project = canonical(cwd);
    this.root = root;
    this.parentModel = model;
    this.parentThinking = thinking;
    this.trusted = trusted;
    this.parentSession = sessionFile && canonical(sessionFile);
    // Delegates started by this manager belong to this Pi session; enumeration
    // (widget, list, kill all) is scoped to them.
    this.ownerSession = this.parentSession || undefined;
    this.ownerId = sessionId;
    this.invocation = invocation;
  }

  resolveMessage(text, file, label) {
    if (text !== undefined && file !== undefined) throw new Error(`Use ${label} or taskFile, not both`);
    return requireText(file === undefined ? text : fs.readFileSync(resolveFile(this.project, file), "utf8"), label);
  }

  list(running = false) {
    // Enumeration is scoped to the owning Pi session so concurrent sessions in
    // the same project only see their own delegates (plus legacy records that
    // predate ownership). Explicit IDs still address any project delegate.
    return this.listAll(running).filter((m) => !m.ownerSession || m.ownerSession === this.ownerSession)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  listAll(running = false) {
    return scan(this.root).filter((m) => inProject(m, this.project) && (!running || !terminal(m)))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id) {
    const m = currentMeta(path.join(this.root, checkedId(id)));
    if (!m || m.id !== id || !inProject(m, this.project)) throw new Error(`No delegate '${id}' in this project`);
    return m;
  }

  async start(options, signal, previous) {
    signal?.throwIfAborted();
    const task = this.resolveMessage(options.task, options.taskFile, "task");
    const id = checkedId(options.id ?? newId());
    const cwd = options.cwd !== undefined ? resolveFile(this.project, options.cwd) : canonical(previous?.cwd ?? this.project);
    if (!fs.statSync(cwd).isDirectory()) throw new Error(`Not a working directory: ${cwd}`);
    const agent = options.agent ?? previous?.agent;
    if (agent !== undefined && (!agent.trim() || /^-/.test(agent) || /[/\\\0]/.test(agent) || agent === "." || agent === "..")) {
      throw new Error("agent must be a named agent folder, not a path or flag");
    }
    const name = options.name ?? `delegate-${id}`;
    const sameProject = cwd === this.project && this.trusted;
    if (options.approve && !sameProject) throw new Error("Cannot auto-approve a different or untrusted project; trust it in Pi first");
    const approve = sameProject && (options.approve ?? previous?.approve ?? true);

    const file = previous?.sessionFile ?? options.sessionFile;
    const sessionFile = file === undefined ? undefined : resolveFile(this.project, file);
    if (sessionFile && options.noSession) throw new Error("Cannot resume with noSession");
    if (sessionFile === this.parentSession && sessionFile) throw new Error("Cannot resume the orchestrator's current session as a delegate");
    if (sessionFile && !fs.statSync(sessionFile).isFile()) throw new Error(`Not a session file: ${sessionFile}`);
    if (sessionFile && scan(this.root).some((m) => !terminal(m) && [m.sessionFile, m.resumeFile].some((f) => f && canonical(f) === sessionFile))) {
      throw new Error("A delegate is already using that session; send to it or stop it first");
    }

    const defaults = options.compatRun ? {} : (readJson(config) ?? {});
    const delegateEnv = options.compatRun ? {} : process.env;
    const model = options.model ?? previous?.launchModel ?? defaults.model ?? delegateEnv.PI_DELEGATE_MODEL ?? this.parentModel?.id ?? process.env.PI_MODEL;
    const fallbackProvider = previous?.launchProvider ?? defaults.provider ?? delegateEnv.PI_DELEGATE_PROVIDER ?? this.parentModel?.provider ?? process.env.PI_PROVIDER;
    const provider = options.provider ?? (options.model === undefined ? fallbackProvider : undefined);
    const thinking = options.thinking ?? previous?.thinking ?? defaults.thinking ?? delegateEnv.PI_DELEGATE_THINKING ?? this.parentThinking ?? process.env.PI_REASONING_LEVEL;
    const piArgs = ["--mode", "rpc", "--name", name];
    if (approve) piArgs.push("--approve");
    if (options.noSession) piArgs.push("--no-session");
    if (agent) piArgs.push("--agent", agent);
    if (model) {
      if (provider) piArgs.push("--provider", provider);
      piArgs.push("--model", model);
    }
    if (thinking) piArgs.push("--thinking", thinking);
    if (sessionFile) piArgs.push("--session", sessionFile);

    const dir = path.join(this.root, id);
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    try { fs.mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (error.code === "EEXIST") throw new Error(`Delegate ID '${id}' is already in use`); throw error; }
    const lock = sessionFile && path.join(this.root, `.session-${createHash("sha256").update(sessionFile).digest("hex")}.lock`);
    let claimed = false;
    const meta = {
      id, dir, task: preview(task, 2000), initialPrompt: task, cwd, projectCwd: this.project,
      invocation: this.invocation, piArgs, agent, name, approve, launchModel: model, launchProvider: provider || undefined, thinking,
      exitWhenIdle: options.keepAlive !== true,
      status: "starting", phase: "starting", createdAt: Date.now(), resumedFrom: previous?.id,
      ownerSession: previous?.ownerSession ?? this.ownerSession,
      ownerId: this.ownerId, notify: options.notify === true,
      resumeFile: sessionFile, resumeLock: lock, ephemeral: options.noSession === true,
    };
    let holder;
    try {
      if (lock) {
        try { fs.writeFileSync(lock, id, { flag: "wx", mode: 0o600 }); }
        catch (error) { if (error.code === "EEXIST") throw new Error(`Resume already claimed for that session; check the owner recorded at ${lock}`); throw error; }
        claimed = true;
      }
      fs.mkdirSync(path.join(dir, "cmds"));
      writeJson(path.join(dir, "meta.json"), meta);
      const runtime = process.argv[1]?.startsWith("/$bunfs/") ? "node" : process.execPath;
      holder = spawn(runtime, [worker, dir], { detached: true, stdio: "ignore" });
      holder.unref();
    } catch (error) {
      if (claimed) fs.unlinkSync(lock);
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    holder.once("error", (error) => {
      writeJson(path.join(dir, "meta.json"), { ...meta, status: "failed", phase: "dead", endedAt: Date.now(), error: error.message });
      if (claimed) fs.unlinkSync(lock);
    });
    return this.poll(id, START_TIMEOUT, signal, (m) => m.ready || m.pendingUi || terminal(m), "startup");
  }

  async resume(id, options, signal) {
    const previous = this.get(id);
    if (!terminal(previous)) throw new Error(`Delegate '${id}' is still live; send to it instead`);
    if (!previous.sessionFile || !fs.existsSync(previous.sessionFile)) throw new Error(`Delegate '${id}' has no persisted session to resume`);
    return this.start({ ...options, id: options.newId, task: options.message }, signal, previous);
  }

  async poll(id, ms, signal, ready, operation) {
    const deadline = Date.now() + ms;
    for (;;) {
      signal?.throwIfAborted();
      const m = this.get(id);
      if (ready(m)) return m;
      if (Date.now() >= deadline) {
        if (operation === "wait") return { ...m, waitOutcome: "timeout" };
        throw new Error(`Delegate '${id}' ${operation} timed out; inspect status and logs (${m.dir})`);
      }
      await delay(Math.min(100, Math.max(0, deadline - Date.now())), undefined, { signal });
    }
  }

  command(m, action, payload) {
    const id = `cmd-${Date.now()}-${randomUUID()}`;
    writeJson(path.join(this.root, m.id, "cmds", `${id}.json`), { id, action, payload });
    return id;
  }

  async send(id, options, signal) {
    signal?.throwIfAborted();
    let m = this.get(id);
    const message = this.resolveMessage(options.message, options.taskFile, "message");
    if (m.phase === "stopping" && !terminal(m)) m = await this.poll(id, 12_000, signal, terminal, "shutdown");
    if (terminal(m)) return { meta: await this.resume(id, { ...options, message, taskFile: undefined }, signal), resumed: true };
    if (!m.invocation) throw new Error(`Delegate '${id}' was launched by the old manager; wait for it to exit or kill it, then send again`);
    const commandId = this.command(m, "prompt", { message, streamingBehavior: options.steer ? "steer" : "followUp" });
    const next = await this.poll(id, START_TIMEOUT, signal, (s) => terminal(s) || s.acks?.[commandId], "send");
    const ack = next.acks?.[commandId];
    if (!ack) {
      // A holder can enter settle-exit just before it sees the command file.
      // Retry only when the file is still there and the holder never took it.
      try { fs.unlinkSync(path.join(this.root, id, "cmds", `${commandId}.json`)); }
      catch (error) {
        if (error.code === "ENOENT") throw new Error(`Delegate '${id}' exited before acknowledging the message; inspect its log before resending`);
        throw error;
      }
      return { meta: await this.resume(id, { ...options, message, taskFile: undefined }, signal), resumed: true };
    }
    if (!ack.success) throw new Error(`Delegate '${id}' rejected the message: ${ack.error}`);
    return { meta: next, ack };
  }

  async wait(id, seconds = 900, signal, ack) {
    if (ack?.disposition === "handled") return { ...this.get(id), waitOutcome: "handled" };
    const result = await this.poll(id, seconds * 1000, signal, (m) => terminal(m) || m.pendingUi ||
      (m.exitWhenIdle === false && m.phase === "idle" && (!ack || (m.settledCount ?? 0) > ack.settledBefore)), "wait");
    const outcome = terminal(result) ? result.status : result.pendingUi ? "blocked"
      : ["failed", "aborted"].includes(result.lastRunStatus) ? result.lastRunStatus : "settled";
    return { ...result, waitOutcome: result.waitOutcome ?? outcome };
  }

  async respond(id, { requestId, value, confirmed, cancelled }, signal) {
    const m = this.get(id);
    if (terminal(m) || !m.pendingUi || !m.lastUiRequest || m.lastUiRequest.id !== requestId) throw new Error(`No pending dialog '${requestId}' on '${id}'`);
    if (!m.invocation) throw new Error(`Delegate '${id}' was launched by the old manager; kill and resume it to use the new tool`);
    if (Number(value !== undefined) + Number(confirmed !== undefined) + Number(cancelled === true) !== 1) throw new Error("Provide exactly one of value, confirmed, or cancelled: true");
    if (cancelled !== true && (m.lastUiRequest.method === "confirm") !== (confirmed !== undefined)) throw new Error("Use confirmed for confirm dialogs and value for other dialogs");
    const cmd = this.command(m, "respond", { type: "extension_ui_response", id: requestId, value, confirmed, cancelled });
    const next = await this.poll(id, START_TIMEOUT, signal, (s) => terminal(s) || s.acks?.[cmd], "respond");
    if (!next.acks?.[cmd]?.success) throw new Error(`Dialog '${requestId}' was no longer pending`);
    return next;
  }

  async kill(id, signal) {
    const m = this.get(id);
    if (terminal(m)) return m;
    this.command(m, "kill");
    return this.poll(id, 12_000, signal, terminal, "kill");
  }

  async killAll(signal) {
    const runs = this.list(true);
    const stopped = await Promise.allSettled(runs.map((m) => this.kill(m.id, signal)));
    return stopped.map((outcome, i) => outcome.status === "fulfilled" ? outcome.value
      : { ...runs[i], status: "unknown", error: String(outcome.reason) });
  }

  read(id, maxChars = 20_000) {
    const m = this.get(id);
    const text = m.lastAssistantText;
    return text ? clip(text, maxChars) + (text.length > maxChars ? `\n[Full reply in ${path.join(m.dir, "meta.json")}]` : "")
      : `(No assistant reply yet; ${m.status}/${m.phase})`;
  }

  async log(id, limit = 40, full = false, signal) {
    const m = this.get(id);
    const file = path.join(this.root, id, "out.jsonl");
    if (!fs.existsSync(file)) return "(No events yet)";
    const lines = [];
    let buffer = "";
    const format = (text) => full ? clip(text, 20_000) : preview(text, 300);
    for await (const chunk of fs.createReadStream(file, { encoding: "utf8", signal })) {
      const records = (buffer + chunk).split("\n");
      buffer = records.pop();
      for (const record of records) {
        let ev;
        try { ev = JSON.parse(record); } catch { continue; }
        const line = timelineLine(ev, format);
        if (!line) continue;
        if (lines.length === limit) lines.shift();
        lines.push(line);
      }
    }
    return [`Delegate ${m.id} — raw events: ${file}`, ...(lines.length ? lines : ["(No events yet)"])].join("\n");
  }
}

function timelineLine(ev, format) {
  switch (ev.type) {
    case "response": return !ev.success ? `! ${ev.command}: ${format(ev.error)}`
      : ev.command === "get_state" ? `Session ${ev.data?.sessionId} · ${ev.data?.model?.id ?? "no model"}` : undefined;
    case "agent_start": return "▶ Run started";
    case "agent_settled": return "■ Settled";
    case "message_end": {
      const m = ev.message;
      const text = textOf(m);
      if (m?.role === "user" || m?.role === "assistant") return text || m.errorMessage ? `${m.role}: ${format(text || m.errorMessage)}` : undefined;
      return;
    }
    case "tool_execution_start": return `Tool ${ev.toolName}: ${format(JSON.stringify(ev.args ?? {}))}`;
    case "tool_execution_end": return ev.isError ? `! ${ev.toolName}: ${format(textOf(ev.result))}` : undefined;
    case "extension_ui_request": return `UI ${ev.method} [${ev.id}]: ${format(ev.title ?? ev.message)}`;
    case "extension_error": return `! Extension: ${format(ev.error)}`;
    case "auto_retry_start": return `Retry ${ev.attempt}/${ev.maxAttempts}: ${format(ev.errorMessage)}`;
    case "compaction_start": return `Compaction (${ev.reason})`;
  }
}
