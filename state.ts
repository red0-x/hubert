import { readdirSync, statSync, openSync, readSync, closeSync, readFileSync, existsSync } from "fs";
import { Database } from "bun:sqlite";
import { homedir } from "os";
import { join, basename } from "path";
import { cachedTailLines, jsonLines, memoAsync } from "./tail-cache";

export { jsonLines }; // re-exported so state.test.ts keeps importing it from here

const HOME = homedir();
const JCODE_SESSIONS = join(process.env.JCODE_HOME ?? join(HOME, ".jcode"), "sessions");
const CLAUDE_PROJECTS = join(process.env.CLAUDE_CONFIG_DIR ?? join(HOME, ".claude"), "projects");
const WORKING_MS = 15_000; // journal touched this recently = working
const RECENT_MS = 30 * 60_000; // show non-active sessions touched this recently
const TAIL_BYTES = 64 * 1024;
/** Prompts that start with this are hubert's own brain calls, so they are not shown as agents. */
export const BRAIN_MARK = "HUBERT-BRAIN";

export type Agent = {
  id: string;
  name: string;
  source: "jcode" | "claude" | "codex" | "omp" | "pi" | "opencode" | "cursor";
  cwd: string;
  repo: string | null;
  model?: string;
  title?: string;
  parent?: string | null;
  state: "working" | "idle" | "closed" | "crashed";
  doing?: string; // last tool intent/description
  lastActive: number;
};

export type FileChange = { path: string; status: string; add: number; del: number };
export type Repo = { root: string; name: string; branch: string; files: FileChange[]; agents: string[] };

/** Last tool_use in a list of messages-with-content, as a short human string. */
export function lastTool(contents: any[][]): string | undefined {
  for (let i = contents.length - 1; i >= 0; i--) {
    const c = contents[i];
    if (!Array.isArray(c)) continue;
    for (let j = c.length - 1; j >= 0; j--) {
      const b = c[j];
      if (b?.type !== "tool_use") continue;
      const inp = b.input ?? {};
      const what = inp.intent ?? inp.description ?? inp.file_path ?? inp.command ?? inp.pattern ?? "";
      return `${b.name}${what ? ": " + String(what).slice(0, 120) : ""}`;
    }
  }
}

/**
 * mtime in ms, or 0 when the path is gone. Journals and transcripts rotate while the dashboard
 * scans them, so a file listed by readdir may be unlinked before it is stat'ed. Callers skip a 0.
 */
function mtimeOf(path: string): number {
  try { return statSync(path).mtimeMs; } catch { return 0; }
}

function alive(pid?: number): boolean {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

const metaCache = new Map<string, { mtime: number; meta: any }>();
function jcodeMeta(jsonPath: string): any {
  let mtime: number;
  try { mtime = statSync(jsonPath).mtimeMs; } catch { return {}; }
  const hit = metaCache.get(jsonPath);
  if (hit && hit.mtime === mtime) return hit.meta;
  let meta: any = {};
  try {
    const { messages, env_snapshots, ...rest } = JSON.parse(readFileSync(jsonPath, "utf8"));
    meta = rest;
  } catch {}
  metaCache.set(jsonPath, { mtime, meta });
  return meta;
}

export function jcodeAgents(now: number, sessionsDir = JCODE_SESSIONS): Agent[] {
  let files: string[];
  try { files = readdirSync(sessionsDir); } catch { return []; }
  const agents: Agent[] = [];
  for (const f of files) {
    if (!f.endsWith(".journal.jsonl")) continue;
    const journal = join(sessionsDir, f);
    const id = f.slice(0, -".journal.jsonl".length);
    const mtime = mtimeOf(journal);
    if (!mtime) continue; // journal rotated away between readdir and stat
    const base = jcodeMeta(join(sessionsDir, id + ".json"));
    // ponytail: skips any session untouched for 30min unless meta says Active; 194 files stat is cheap
    if (now - mtime > RECENT_MS && base.status !== "Active") continue;
    const lines = cachedTailLines(journal, TAIL_BYTES);
    const meta = { ...base, ...(lines.findLast((l) => l.meta)?.meta ?? {}) };
    const status = meta.status;
    if (typeof meta.title === "string" && meta.title.startsWith(BRAIN_MARK)) continue;
    const crashed = typeof status === "object" && status && "Crashed" in status;
    if (status !== "Active" && !crashed && now - mtime > RECENT_MS) continue;
    const live = status === "Active" && alive(meta.last_pid);
    if (status === "Active" && !live && now - mtime > RECENT_MS) continue;
    const state: Agent["state"] = crashed ? "crashed" : !live ? "closed" : now - mtime < WORKING_MS ? "working" : "idle";
    agents.push({
      id,
      name: meta.short_name ?? id,
      source: "jcode",
      cwd: meta.working_dir ?? "",
      repo: null,
      model: meta.model,
      title: meta.title,
      parent: meta.parent_id ?? null,
      state,
      doing: lastTool(lines.flatMap((l) => (l.append_messages ?? []).map((m: any) => m.content))),
      lastActive: mtime,
    });
  }
  return agents;
}

/** Claude session title. An explicit /rename (custom-title) wins, then the generated ai-title, then the slug Claude stamps on every record. */
export function claudeTitle(lines: any[]): string | undefined {
  const custom = lines.findLast((l) => l.type === "custom-title" && typeof l.customTitle === "string")?.customTitle;
  if (custom) return custom;
  const ai = lines.findLast((l) => l.type === "ai-title" && typeof l.aiTitle === "string")?.aiTitle;
  if (ai) return ai;
  return lines.findLast((l) => typeof l.slug === "string")?.slug;
}

/** A subagent (sidechain) transcript records isSidechain:true on its records; the newest record tells the file apart from its main session. */
export function isSidechainTranscript(lines: any[]): boolean {
  return lines.findLast((l) => typeof l.isSidechain === "boolean")?.isSidechain === true;
}

export function claudeAgents(now: number, projectsDir = CLAUDE_PROJECTS): Agent[] {
  let dirs: string[];
  try { dirs = readdirSync(projectsDir); } catch { return []; }
  const agents: Agent[] = [];
  for (const d of dirs) {
    let files: string[];
    try { files = readdirSync(join(projectsDir, d)); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      const p = join(projectsDir, d, f);
      const mtime = mtimeOf(p);
      if (!mtime || now - mtime > RECENT_MS) continue; // gone, or untouched for 30 min
      const lines = cachedTailLines(p, TAIL_BYTES);
      if (isSidechainTranscript(lines)) continue; // subagent runs are not top-level agents
      const cwd = lines.findLast((l) => l.cwd)?.cwd;
      if (!cwd) continue;
      const id = f.slice(0, -6);
      agents.push({
        id,
        name: `cc-${basename(cwd)}-${id.slice(0, 4)}`,
        source: "claude",
        cwd,
        repo: null,
        model: lines.findLast((l) => l.message?.model)?.message.model,
        title: claudeTitle(lines),
        state: now - mtime < WORKING_MS ? "working" : "idle",
        doing: lastTool(lines.filter((l) => l.type === "assistant").map((l) => l.message?.content)),
        lastActive: mtime,
      });
    }
  }
  return agents;
}

// ---- Other agents. Discovery only: state, repo, model, last tool. Codex and Claude formats were checked against real files; omp, pi, opencode and cursor follow their documented layouts and are untested on a real install. ----

function head(path: string, bytes = 64 * 1024): string {
  const fd = openSync(path, "r");
  try { const buf = Buffer.alloc(Math.min(statSync(path).size, bytes)); readSync(fd, buf, 0, buf.length, 0); return buf.toString("utf8"); } finally { closeSync(fd); }
}

/** Recently modified files under `dir` matching `want`, at most `depth` directory levels down. */
function recentFiles(dir: string, depth: number, want: (name: string) => boolean, now: number): { path: string; mtime: number }[] {
  const out: { path: string; mtime: number }[] = [];
  const walk = (d: string, left: number) => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (left > 0) walk(p, left - 1); }
      else if (want(n) && now - st.mtimeMs < RECENT_MS) out.push({ path: p, mtime: st.mtimeMs });
    }
  };
  walk(dir, depth);
  return out;
}

const state = (now: number, mtime: number): Agent["state"] => (now - mtime < WORKING_MS ? "working" : "idle");
const short = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").slice(0, 120);

/** Last tool call in Codex rollout lines: function_call (JSON args) or custom_tool_call (JS source containing "cmd"). */
export function codexDoing(lines: any[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const p = lines[i]?.type === "response_item" ? lines[i].payload : null;
    if (p?.type !== "function_call" && p?.type !== "custom_tool_call") continue;
    let what = "";
    try { const a = JSON.parse(p.arguments); what = a.cmd ?? a.command ?? ""; } catch {}
    what ||= /"cmd":"((?:[^"\\]|\\.){1,160})/.exec(String(p.input ?? p.arguments ?? ""))?.[1] ?? "";
    return `${p.name}${what ? ": " + short(what) : ""}`;
  }
}

function codexAgents(now: number): Agent[] {
  const root = join(process.env.CODEX_HOME ?? join(HOME, ".codex"), "sessions");
  const files: { path: string; mtime: number }[] = [];
  for (let back = 0; back < 3; back++) {
    const d = new Date(now - back * 86_400_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    files.push(...recentFiles(join(root, String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate())), 0, n => n.endsWith(".jsonl"), now));
  }
  const agents: Agent[] = [];
  for (const { path, mtime } of files) {
    try {
      const lines = cachedTailLines(path, TAIL_BYTES);
      const meta = jsonLines(head(path).split("\n")[0] ?? "")[0]?.payload;
      const cwd: string = lines.findLast((l) => l.type === "turn_context")?.payload?.cwd ?? meta?.cwd ?? "";
      const id: string = meta?.id ?? /([0-9a-f-]{36})\.jsonl$/.exec(path)?.[1] ?? basename(path);
      if (!cwd) continue;
      agents.push({ id, name: `cx-${basename(cwd)}-${id.slice(0, 4)}`, source: "codex", cwd, repo: null, model: (lines.findLast((l) => l.type === "turn_context") ?? jsonLines(head(path)).find((l) => l.type === "turn_context"))?.payload?.model,
        state: state(now, mtime), doing: codexDoing(lines), lastActive: mtime });
    } catch {}
  }
  return agents;
}

/** omp and pi share one JSONL format: header {type:"session",id,cwd} (omp precedes it with a title slot), then message entries. */
export function piDoing(lines: any[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const content = lines[i]?.message?.content;
    if (!Array.isArray(content)) continue; // drift: content may be a string, a single block, or absent
    for (let k = content.length - 1; k >= 0; k--) {
      const b = content[k];
      if (b?.type !== "toolCall" && b?.type !== "tool_use") continue;
      const a = b.arguments ?? b.input ?? {};
      const what = a.command ?? a.cmd ?? a.path ?? a.file_path ?? a.pattern ?? "";
      return `${b.name}${what ? ": " + short(what) : ""}`;
    }
  }
}

function piAgents(now: number, source: "omp" | "pi", root: string): Agent[] {
  const agents: Agent[] = [];
  for (const { path, mtime } of recentFiles(root, 2, n => n.endsWith(".jsonl"), now)) {
    try {
      const header = jsonLines(head(path, 8192)).find((l) => l.type === "session");
      if (!header?.cwd || header.parentSession) continue; // subagent runs would flood the list
      const lines = cachedTailLines(path, TAIL_BYTES);
      const id: string = header.id ?? basename(path, ".jsonl");
      agents.push({ id, name: `${source}-${basename(header.cwd)}-${id.slice(0, 4)}`, source, cwd: header.cwd, repo: null,
        model: lines.findLast((l) => l.message?.model)?.message.model, state: state(now, mtime), doing: piDoing(lines), lastActive: mtime });
    } catch {}
  }
  return agents;
}

/** OpenCode 1.17+ keeps sessions in SQLite. Older JSON stores are not read. */
function opencodeAgents(now: number): Agent[] {
  const dir = join(process.env.XDG_DATA_HOME ?? join(HOME, ".local/share"), "opencode");
  const db = ["opencode.db", "opencode-next.db"].map((f) => join(dir, f)).find(existsSync);
  if (!db) return [];
  let conn: Database | undefined;
  try {
    conn = new Database(db, { readonly: true });
    // v2 renamed table `session` to `session_v2`; both expose id/title/directory/parent_id/model/time_updated/time_archived.
    const has = (name: string) => { try { return !!conn!.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name); } catch { return false; } };
    const table = ["session_v2", "session"].find(has);
    if (!table) return [];
    const rows = conn.query(`SELECT id, title, directory, parent_id, model, time_updated FROM ${table} WHERE time_archived IS NULL AND time_updated > ? AND parent_id IS NULL ORDER BY time_updated DESC LIMIT 20`).all(now - RECENT_MS) as any[];
    return rows.map((r) => {
      let model: string | undefined; try { model = JSON.parse(r.model)?.id; } catch {}
      return { id: r.id, name: `oc-${basename(r.directory ?? "")}-${String(r.id).slice(-4)}`, source: "opencode" as const, cwd: r.directory ?? "", repo: null, model, title: r.title,
        state: state(now, r.time_updated), doing: r.title ? short(r.title) : undefined, lastActive: r.time_updated };
    });
  } catch { return []; } finally { conn?.close(); }
}

/** Cursor project folders are the cwd with "/" and "." turned into "-", which is ambiguous. Resolve by walking real directories. */
export function resolveSlug(slug: string, base = "/"): string | null {
  const parts = slug.split("-");
  // Each (dir, index) is probed once, and the whole walk is capped, so a long dash-heavy
  // slug cannot turn one poll into an unbounded run of stat calls.
  const memo = new Map<string, string | null>();
  let budget = 10_000;
  const go = (dir: string, i: number): string | null => {
    if (i === parts.length) return dir;
    const key = `${dir}\u0000${i}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    if (budget-- <= 0) return null;
    for (let j = parts.length; j > i; j--) {
      for (const name of [parts.slice(i, j).join("-"), "." + parts.slice(i, j).join("-")]) {
        const next = join(dir, name);
        if (existsSync(next)) {
          const r = go(next, j);
          if (r) { memo.set(key, r); return r; }
        }
      }
    }
    memo.set(key, null);
    return null;
  };
  return go(base, 0);
}

function cursorAgents(now: number): Agent[] {
  const root = join(process.env.CURSOR_HOME ?? join(HOME, ".cursor"), "projects");
  const agents: Agent[] = [];
  for (const { path, mtime } of recentFiles(root, 4, n => n.endsWith(".jsonl"), now)) {
    const rel = path.slice(root.length + 1).split("/");
    if (rel[1] !== "agent-transcripts" || rel.includes("subagents")) continue;
    const cwd = resolveSlug(rel[0]!); if (!cwd) continue;
    try {
      const lines = cachedTailLines(path, TAIL_BYTES);
      const id = basename(path, ".jsonl");
      agents.push({ id, name: `cur-${basename(cwd)}-${id.slice(0, 4)}`, source: "cursor", cwd, repo: null, state: state(now, mtime),
        doing: lastTool(lines.map((l) => l.message?.content)), lastActive: mtime });
    } catch {}
  }
  return agents;
}

const GIT_TTL = 1000; // status/diff/rev-parse are re-run at most once per second, shared by all polls

/** Run one git command and resolve its stdout, or null on a non-zero exit. Async so many can overlap. */
async function runGit(cwd: string, args: string[]): Promise<string | null> {
  const proc = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "ignore" });
  const [out, code] = await Promise.all([new Response(proc.stdout as ReadableStream<Uint8Array>).text(), proc.exited]);
  return code === 0 ? out : null;
}

/** Memoized git: identical (cwd, args) within a second returns the cached stdout, in-flight runs are shared. */
function git(cwd: string, args: string[]): Promise<string | null> {
  return memoAsync(`git\u0000${cwd}\u0000${args.join("\u0000")}`, GIT_TTL, () => runGit(cwd, args));
}

// Repo roots never change for a given cwd, so the resolved promise is kept for the process lifetime.
const rootCache = new Map<string, Promise<string | null>>();
function repoRoot(cwd: string): Promise<string | null> {
  let p = rootCache.get(cwd);
  if (!p) { p = git(cwd, ["rev-parse", "--show-toplevel"]).then((out) => out?.trim() || null); rootCache.set(cwd, p); }
  return p;
}

/** Merge `git status --porcelain` and `git diff --numstat HEAD` output. */
export function parseChanges(porcelain: string, numstat: string): FileChange[] {
  const counts = new Map<string, [number, number]>();
  for (const line of numstat.split("\n")) {
    const [a, d, ...rest] = line.split("\t");
    if (rest.length) counts.set(numstatDest(rest.join("\t")), [Number(a) || 0, Number(d) || 0]);
  }
  const files: FileChange[] = [];
  for (const line of porcelain.split("\n")) {
    if (line.length < 4 || line.startsWith("##")) continue;
    let path = line.slice(3);
    if (path.includes(" -> ")) path = path.split(" -> ")[1]!;
    const [add, del] = counts.get(path) ?? [0, 0];
    files.push({ path, status: line.slice(0, 2).trim() || "?", add, del });
  }
  return files;
}

/**
 * git renders a rename's numstat path as "old => new" or "dir/{old => new}/file".
 * Key the counts by the destination so the porcelain path (which is also the destination) finds them.
 */
export function numstatDest(path: string): string {
  const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(path);
  // A move up a level prints as "a/{b => }/c", whose destination is "a/c", not "a//c".
  if (brace) return brace[3] ? `${brace[1]}${brace[3]}${brace[4]}` : `${brace[1]}${brace[4].replace(/^\//, "")}`;
  const arrow = path.lastIndexOf(" => ");
  return arrow === -1 ? path : path.slice(arrow + 4);
}

export async function repoInfo(root: string): Promise<Omit<Repo, "agents">> {
  const [porcelain, numstat] = await Promise.all([
    git(root, ["status", "--porcelain=v1", "-b", "--untracked-files=all"]),
    git(root, ["diff", "--numstat", "HEAD"]),
  ]);
  const branch = (porcelain ?? "").match(/^## (?:No commits yet on )?([^.\s]+)/)?.[1] ?? "?";
  return { root, name: basename(root), branch, files: parseChanges(porcelain ?? "", numstat ?? "") };
}

export type State = { now: number; agents: Agent[]; repos: Repo[] };

// ponytail: one second, matching the client's 1.5s poll; the 4 polled endpoints share one compute
const COLLECT_TTL = 1000;

/**
 * Snapshot of agents and their repos. Cached for a second with in-flight dedupe so /api/state,
 * /api/edits and /api/diff in one poll cycle pay for the directory scans and git calls once.
 */
export function collect(): Promise<State> {
  return memoAsync("collect", COLLECT_TTL, collectOnce);
}

async function collectOnce(): Promise<State> {
  const now = Date.now();
  const piRoot = (dir: string) => join(HOME, dir, "agent", "sessions");
  const agents = [...jcodeAgents(now), ...claudeAgents(now), ...codexAgents(now), ...piAgents(now, "omp", piRoot(".omp")), ...piAgents(now, "pi", piRoot(".pi")), ...opencodeAgents(now), ...cursorAgents(now)].sort((a, b) => b.lastActive - a.lastActive);
  // Resolve every agent's repo root in parallel, then the changed files of each distinct repo in parallel.
  const roots = await Promise.all(agents.map((a) => (a.cwd ? repoRoot(a.cwd) : Promise.resolve(null))));
  agents.forEach((a, i) => { a.repo = roots[i] ?? null; });
  const distinct = [...new Set(agents.filter((a) => a.repo && a.state !== "closed" && a.state !== "crashed").map((a) => a.repo!))];
  const repos = new Map<string, Repo>((await Promise.all(distinct.map(repoInfo))).map((info) => [info.root, { ...info, agents: [] }]));
  for (const a of agents) {
    if (!a.repo || a.state === "closed" || a.state === "crashed") continue;
    repos.get(a.repo)!.agents.push(a.name);
  }
  return { now, agents, repos: [...repos.values()] };
}
