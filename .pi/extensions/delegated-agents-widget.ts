/** One delegation backend, exposed to the assistant and displayed below the editor. */
import type { ExtensionAPI, ExtensionContext, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateHead, truncateTail } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { truncateToWidth, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import fs from "node:fs";
import path from "node:path";
import { DelegateManager, piInvocation, snapshot } from "./delegated-agents/manager.mjs";
import { newId, terminal } from "./delegated-agents/state.mjs";

type Meta = ReturnType<DelegateManager["get"]>;
const WIDGET = "delegated-agents";
const VISIBLE_MS = 120_000;

function formatTokens(n: number) {
	return n < 1000 ? `${n}` : n < 1_000_000 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(1)}M`;
}

function clean(text: string) {
	// Never forward terminal control characters from prompts or child output.
	return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim();
}

function formatLine(m: Meta, fg: (color: ThemeColor, text: string) => string, width: number) {
	const ended = terminal(m);
	const seconds = ((m.endedAt ?? Date.now()) - (m.startedAt ?? m.createdAt)) / 1000;
	const waiting = !ended && m.pendingUi;
	const mark = waiting ? fg("warning", "⚠") : m.status === "done" ? fg("success", "✓") : ended ? fg("warning", "×")
		: m.phase === "idle" ? fg("dim", "○") : fg("accent", "●");
	const name = clean(m.agent ? `${m.agent} (${m.id})` : m.id);
	const status = waiting ? `UI: ${m.lastUiRequest?.method ?? "dialog"}` : ended ? m.status : m.phase;
	const tokens = m.stats?.tokens?.total ?? m.totalTokens ?? 0;
	const cost = m.stats?.cost ?? m.cost ?? 0;
	const stats = [`${seconds.toFixed(1)}s`, status, tokens > 0 ? `${formatTokens(tokens)} tok` : "", cost > 0 ? `$${cost.toFixed(cost < 0.01 ? 4 : 2)}` : ""].filter(Boolean).join("  ");
	const activity = waiting ? m.lastUiRequest?.title : m.streamingText ?? m.lastAssistantText ?? m.lastTool ?? m.error;
	const snippet = activity && clean(activity);
	return truncateToWidth(`${mark} ${fg("accent", name)}  ${fg("dim", stats)}${snippet ? `  ${fg("muted", snippet.length > 48 ? `…${snippet.slice(-48)}` : snippet)}` : ""}`, width).trimEnd();
}

const str = (description: string) => Type.Optional(Type.String({ description }));
const flag = (description: string) => Type.Optional(Type.Boolean({ description }));
const bounded = (description: string, maximum: number, minimum = 1) => Type.Optional(Type.Integer({ description, minimum, maximum }));

const parameters = Type.Object({
	action: StringEnum(["start", "list", "status", "log", "read", "send", "wait", "kill", "resume", "respond"] as const),
	id: str("Delegate ID; optional custom ID on start"),
	newId: str("Optional custom ID for a resumed delegate"),
	task: str("Initial task for start"),
	taskFile: str("Path relative to this project containing the task or follow-up"),
	message: str("Follow-up for send or resume"),
	agent: str("Named project agent; omit for a generic delegate"),
	name: str("Pi session display name"),
	cwd: str("Child working directory; defaults to this project or the resumed delegate's directory"),
	provider: str("Provider override"),
	model: str("Model ID or pattern override; accepts provider/model"),
	thinking: Type.Optional(StringEnum(["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const)),
	sessionFile: str("Existing Pi session file to open with start (must not be open elsewhere)"),
	approve: flag("Auto-approve project resources only in this already-trusted project; set false to omit --approve"),
	keepAlive: flag("Leave process running after settle to accept follow-ups on the same ID"),
	noSession: flag("Ephemeral: do not persist a resumable Pi session"),
	wait: flag("Wait for this start, send, or resume to settle instead of returning promptly"),
	timeoutSeconds: bounded("Wait limit (default 900 seconds); timing out does not kill a delegate", 86_400),
	running: flag("List only live delegates"),
	all: flag("Kill all live delegates in this project instead of specifying an ID"),
	steer: flag("Send during the current run instead of queuing a follow-up"),
	limit: bounded("Maximum log entries or list rows (default 40)", 200),
	full: flag("Preserve multiline log entries instead of compact previews"),
	maxChars: bounded("Maximum characters returned by read (default 20000)", 50_000),
	requestId: str("Pending UI request ID from status"),
	value: str("Dialog text or selected option"),
	confirmed: flag("Answer yes (true) or no (false) to a confirmation"),
	cancelled: flag("Cancel the pending dialog"),
});

function result(value: unknown, details: Record<string, unknown> = {}, isError = false, tail = false) {
	const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
	const truncated = (tail ? truncateTail : truncateHead)(text);
	const hint = details.logs ? ` Full delegate data is in ${details.logs}.` : "";
	return {
		content: [{ type: "text" as const, text: truncated.content + (truncated.truncated ? `\n[Output truncated.${hint}]` : "") }],
		details,
		isError,
	};
}

function stateResult(meta: Meta, extra = {}) {
	const state = { ...snapshot(meta), waitOutcome: meta.waitOutcome, ...extra };
	return result(state, state, ["failed", "aborted", "stale", "exited"].includes(meta.status) ||
		(meta.phase === "idle" && ["failed", "aborted"].includes(meta.lastRunStatus)));
}

export default function delegatedAgentsWidgetExtension(pi: ExtensionAPI) {
	const invocation = piInvocation();
	const managerFor = (ctx: ExtensionContext) => new DelegateManager({
		cwd: ctx.cwd, model: ctx.model, thinking: ctx.thinkingLevel,
		trusted: ctx.isProjectTrusted(), sessionFile: ctx.sessionManager.getSessionFile(),
		sessionId: ctx.sessionManager.getSessionId(), invocation,
	});
	let ticker: ReturnType<typeof setInterval> | undefined;
	let ui: TUI | undefined;
	let rows: Meta[] = [];

	pi.on("session_start", (_event, ctx) => {
		const manager = managerFor(ctx);
		const tick = () => {
			try {
				const previous = rows;
				const delegates = manager.list();
				for (const m of manager.listAll()) {
					if (!m.notify || m.ownerId !== manager.ownerId || !(terminal(m) || (m.exitWhenIdle === false && m.phase === "idle"))) continue;
					const marker = path.join(m.dir, "completion-notified");
					if (fs.existsSync(marker)) continue;
					const status = terminal(m) ? m.status : (m.lastRunStatus ?? "done");
					pi.sendMessage({ customType: "delegate-completed", display: true,
						content: `Delegate ${m.id}${m.agent ? ` (${m.agent})` : ""} finished: ${status}. Use delegate read/status to collect its result and continue the work.` },
						{ triggerTurn: true, deliverAs: "followUp" });
					fs.writeFileSync(marker, "notified\n", { mode: 0o600 });
				}
				rows = delegates.filter((m) => !terminal(m) || Date.now() - (m.endedAt ?? m.createdAt) < VISIBLE_MS).reverse();
				if (rows.length || previous.length) ui?.requestRender();
			} catch { /* an unavailable state directory should not break the editor */ }
		};
		if (ctx.mode === "tui") ctx.ui.setWidget(WIDGET, (tui, theme) => {
			ui = tui;
			return { invalidate() {}, render(width: number) { return rows.map((row) => formatLine(row, theme.fg.bind(theme), width)); } };
		}, { placement: "belowEditor" });
		tick();
		ticker = setInterval(tick, 500).unref();
	});
	pi.on("session_shutdown", (_event, ctx) => {
		clearInterval(ticker);
		ticker = undefined;
		rows = [];
		ui = undefined;
		if (ctx.mode === "tui") ctx.ui.setWidget(WIDGET, undefined);
	});

	pi.registerTool({
		name: "delegate", label: "Delegate",
		description: "Start, monitor and manage isolated background Pi agents. Start returns a delegate ID; use list/status/log/wait/read to monitor and collect work. Send queues a follow-up or steers a live delegate. Send to an exited delegate or explicitly resume to continue its saved conversation under a new ID. Kill stops work; respond answers a pending child dialog. Use the delegate skill for playbooks.",
		promptSnippet: "Delegate project work to background agents, check progress, and continue saved agent conversations",
		parameters,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const manager = managerFor(ctx);
			const id = params.id;
			if (["status", "log", "read", "send", "wait", "resume", "respond"].includes(params.action) && !id) throw new Error(`${params.action} requires id`);
			const maybeWait = async (meta: Meta, ack?: unknown) => params.wait && !terminal(meta) ? manager.wait(meta.id, params.timeoutSeconds, signal, ack) : meta;
			switch (params.action) {
				case "start": return stateResult(await maybeWait(await manager.start({ ...params, notify: !params.wait }, signal)));
				case "list": {
					const matches = manager.list(params.running);
					const delegates = matches.slice(0, params.limit ?? 40).map((m) => {
						const { id, status, phase, agent, runtimeSeconds, cost, pendingUi, task } = snapshot(m);
						return { id, status, phase, agent, runtimeSeconds, cost, pendingUi: pendingUi?.id, task: task?.slice(0, 100) };
					});
					return result({ total: matches.length, delegates }, { total: matches.length, delegates });
				}
				case "status": return stateResult(manager.get(id!));
				case "log": return result(await manager.log(id!, params.limit, params.full, signal), { id, logs: manager.get(id!).dir }, false, true);
				case "read": return result(manager.read(id!, params.maxChars), { id, logs: manager.get(id!).dir });
				case "send": {
					const { meta, ack, resumed } = await manager.send(id!, { ...params, notify: !params.wait }, signal);
					return stateResult(await maybeWait(meta, ack), resumed ? { resumedFrom: id } : { disposition: ack?.disposition });
				}
				case "wait": return stateResult(await manager.wait(id!, params.timeoutSeconds, signal));
				case "kill": {
					if (params.all === true && !id) {
						// Scoped like list: only this session's live delegates.
						const stopped = await manager.killAll(signal);
						const delegates = stopped.map((m) => ({ id: m.id, status: m.status, ...(m.error ? { error: m.error } : {}) }));
						return result({ delegates }, { delegates }, delegates.some((d) => d.error));
					}
					if (!id || params.all === true) throw new Error("kill requires either id or all: true");
					return stateResult(await manager.kill(id, signal));
				}
				case "resume": return stateResult(await maybeWait(await manager.resume(id!, { ...params, notify: !params.wait }, signal)));
				case "respond": return stateResult(await manager.respond(id!, params, signal));
			}
		},
	});

	pi.registerTool({
		name: "run_agent", label: "Run agent",
		description: "Run one named agent, wait for its final reply, and keep no resumable session. For background starts, parallel work, and follow-ups, use delegate instead.",
		parameters: Type.Object({ agent: Type.String({ description: "Project agent name" }), task: Type.String({ description: "Task to perform" }) }),
		async execute(_toolCallId, { agent, task }, signal, _onUpdate, ctx) {
			const manager = managerFor(ctx);
			const id = newId();
			try {
				if (!task.trim()) throw new Error("task is required");
				const started = await manager.start({ agent, task: `Task: ${task}`, id, noSession: true, compatRun: true }, signal);
				const meta = terminal(started) ? started : await manager.wait(id, undefined, signal);
				for (const record of meta.usageByModel ?? []) pi.appendUsage({ kind: "subagent", note: agent, ...record });
				if (meta.status !== "done") return result(`Agent run did not complete: ${meta.error ?? meta.waitOutcome ?? meta.status}`, { id, logs: meta.dir }, true);
				return result(manager.read(id), { id, logs: meta.dir });
			} finally {
				// An interrupted blocking call must not leave an ephemeral child behind.
				await manager.kill(id).catch(() => undefined);
			}
		},
	});
}
