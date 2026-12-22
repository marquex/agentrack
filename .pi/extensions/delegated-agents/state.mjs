import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const stateDir = () => path.resolve(process.env.PI_DELEGATE_DIR || path.join(os.tmpdir(), "pi-delegates"));
export const terminal = (m) => !["starting", "running"].includes(m.status);
export const newId = () => `d${randomUUID().slice(0, 8)}`;
export const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const dialogMethods = new Set(["select", "confirm", "input", "editor"]);

export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

export function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

export function currentMeta(dir) {
  const file = path.join(dir, "meta.json");
  const m = readJson(file);
  if (!m || terminal(m)) return m;
  if (pidAlive(m.holderPid) || pidAlive(m.pid) || (!m.holderPid && !m.pid && Date.now() - m.createdAt < 30_000)) return m;
  let endedAt = m.lastSettledAt ?? m.createdAt;
  try { endedAt = fs.statSync(file).mtimeMs; } catch { /* use last known timestamp */ }
  return { ...m, status: "stale", phase: "dead", endedAt, pendingUi: false, error: "Delegate process is gone" };
}

export function scan(root) {
  let dirs;
  try { dirs = fs.readdirSync(root, { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  return dirs.flatMap((entry) => {
    if (!entry.isDirectory() || !idPattern.test(entry.name)) return [];
    try {
      const m = currentMeta(path.join(root, entry.name));
      return m && m.id === entry.name ? [m] : [];
    } catch { return []; } // a damaged record must not hide all other delegates
  });
}

export function canonical(file) {
  try { return fs.realpathSync(file); } catch { return path.resolve(file); }
}

export function inProject(m, project) {
  const owner = m.projectCwd ?? m.cwd;
  return typeof owner === "string" && canonical(owner) === project;
}

export function textOf(message) {
  if (typeof message?.content === "string") return message.content.trim();
  return (message?.content ?? []).filter((p) => p.type === "text").map((p) => p.text).join("\n").trim();
}

export function clip(text, max) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export const preview = (text, max) => clip(String(text ?? "").replace(/\s+/g, " ").trim(), max);
