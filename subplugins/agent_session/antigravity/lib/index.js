import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
// ../sdk/lib/index.js
/** Shared ingestion pipeline for local coding-agent session providers. */
const SOURCE_TYPE = "agent_session";
const MAX_EVENT_CHARS = 4e3;
const MAX_READ_BYTES = 4194304;
function emptyCursor(path = "", sessionId = "") {
	return {
		path,
		byte_offset: 0,
		size: 0,
		mtime_ms: 0,
		session_id: sessionId,
		pending_tools: [],
		pending_anchor: null,
		pending_ts: null,
		cwd: null,
		ai_title: null,
		has_user_input: false,
		last_sync_at: null
	};
}
function parseCursor(raw) {
	if (!raw) return null;
	try {
		const o = JSON.parse(raw);
		if (!o || typeof o !== "object") return null;
		return {
			path: typeof o.path === "string" ? o.path : "",
			byte_offset: typeof o.byte_offset === "number" ? o.byte_offset : 0,
			size: typeof o.size === "number" ? o.size : 0,
			mtime_ms: typeof o.mtime_ms === "number" ? o.mtime_ms : 0,
			session_id: typeof o.session_id === "string" ? o.session_id : "",
			pending_tools: Array.isArray(o.pending_tools) ? o.pending_tools.filter((x) => typeof x === "string") : [],
			pending_anchor: typeof o.pending_anchor === "string" ? o.pending_anchor : null,
			pending_ts: typeof o.pending_ts === "string" ? o.pending_ts : null,
			cwd: typeof o.cwd === "string" ? o.cwd : null,
			ai_title: typeof o.ai_title === "string" ? o.ai_title : null,
			has_user_input: Boolean(o.has_user_input),
			last_sync_at: typeof o.last_sync_at === "string" ? o.last_sync_at : null
		};
	} catch {
		return null;
	}
}
function nowShanghaiRfc3339(date = /* @__PURE__ */ new Date()) {
	return `${new Date(date.getTime() + 288e5).toISOString().slice(0, 19)}+08:00`;
}
function normalizeTimestamp(raw) {
	if (raw === null || raw === void 0) return nowShanghaiRfc3339();
	if (typeof raw === "number" && Number.isFinite(raw)) {
		const ms = raw > 1e11 ? raw : raw * 1e3;
		return nowShanghaiRfc3339(new Date(ms));
	}
	const s = String(raw).trim();
	if (!s) return nowShanghaiRfc3339();
	if (/^\d+(\.\d+)?$/.test(s)) {
		const n = Number(s);
		if (Number.isFinite(n)) {
			const ms = n > 1e11 ? n : n * 1e3;
			return nowShanghaiRfc3339(new Date(ms));
		}
	}
	const parsed = Date.parse(s);
	if (Number.isFinite(parsed)) return nowShanghaiRfc3339(new Date(parsed));
	const bare = s.replace(" ", "T");
	const withTz = /(?:Z|[+-]\d{2}:?\d{2})$/.test(bare) ? bare : `${bare}+08:00`;
	const parsed2 = Date.parse(withTz);
	if (Number.isFinite(parsed2)) return nowShanghaiRfc3339(new Date(parsed2));
	return nowShanghaiRfc3339();
}
function canonicalizePath(path) {
	try {
		return realpathSync(path);
	} catch {
		return normalize(resolve(path));
	}
}
/** Matches legacy Rust cursor keys (`<provider>:<sha256(canonPath)[..16]>`). */
function cursorKey(provider, filePath) {
	const canon = canonicalizePath(filePath);
	return `${provider}:${createHash("sha256").update(canon).digest("hex").slice(0, 16)}`;
}
function expandTilde(raw) {
	const t = raw.trim();
	if (t === "~") return homedir();
	if (t.startsWith("~/") || t.startsWith("~\\")) return resolve(homedir(), t.slice(2));
	return t;
}
function isUnderPath(candidate, root) {
	const nc = canonicalizePath(candidate);
	const nr = canonicalizePath(root);
	if (process.platform === "win32") {
		const c = nc.toLowerCase();
		const r = nr.toLowerCase().replace(/[\\/]+$/, "");
		return c === r || c.startsWith(`${r}\\`) || c.startsWith(`${r}/`);
	}
	const rt = nr.replace(/\/+$/, "") || "/";
	return nc === rt || (rt === "/" ? nc.startsWith("/") : nc.startsWith(`${rt}/`));
}
function isExcludedPath(candidate, mirroRoot, excludePaths, dshHome) {
	if (!candidate.trim()) return false;
	if (isUnderPath(candidate, mirroRoot)) return true;
	if (dshHome && isUnderPath(candidate, dshHome)) return true;
	return excludePaths.some((raw) => {
		const p = raw.trim();
		return p ? isUnderPath(candidate, expandTilde(p)) : false;
	});
}
function isMirroPrompt(text) {
	const t = text.trimStart();
	return t.startsWith("请按 mirro-memory 规范") || t.startsWith("请对我的 Mirro 本地知识库执行一次") || t.includes("mirro-memory") && t.includes("search --channel") && t.includes("todo add");
}
function pathBasename(raw) {
	const t = raw.trim().replace(/[\\/]+$/, "");
	if (!t) return "";
	const parts = t.split(/[\\/]/);
	return parts[parts.length - 1] ?? t;
}
function projectChannel(provider, projectPath) {
	return `${provider} · ${(projectPath ? pathBasename(projectPath) : "") || "未分类"}`;
}
function truncateText(text, maxChars) {
	const chars = Array.from(text);
	if (chars.length <= maxChars) return text;
	return `${chars.slice(0, maxChars).join("")}\n…(已截断，原长 ${chars.length} 字)`;
}
function truncateInline(text, maxChars) {
	const col = text.trim().replace(/\s+/g, " ");
	const chars = Array.from(col);
	if (chars.length <= maxChars) return col;
	return `${chars.slice(0, Math.max(0, maxChars - 1)).join("")}…`;
}
function formatToolSummary(items) {
	if (items.length === 0) return "";
	const prefix = "[工具] ";
	const full = `${prefix}${items.join(" · ")}`;
	if (Array.from(full).length <= 300) return full;
	const suffix = ` … 共 ${items.length} 次工具调用`;
	const budget = Math.max(0, 300 - Array.from(prefix).length - Array.from(suffix).length);
	let acc = "";
	let used = 0;
	for (let i = 0; i < items.length; i++) {
		const it = items[i] ?? "";
		const sep = i === 0 ? "" : " · ";
		const add = Array.from(sep).length + Array.from(it).length;
		if (used + add > budget) {
			if (i === 0) acc = Array.from(it).slice(0, budget).join("");
			break;
		}
		acc += sep + it;
		used += add;
	}
	return `${prefix}${acc}${suffix}`;
}
function readIncrementalLines(filePath, prev) {
	const st = statSync(filePath);
	const size = st.size;
	const mtimeMs = Math.trunc(st.mtimeMs);
	if (prev && size === prev.size && mtimeMs === prev.mtime_ms && prev.byte_offset <= size) return {
		unchanged: true,
		lines: [],
		newOffset: prev.byte_offset,
		size,
		mtimeMs,
		reset: false
	};
	const reset = Boolean(prev && (size < prev.byte_offset || mtimeMs < prev.mtime_ms));
	const start = prev && !reset ? prev.byte_offset : 0;
	if (size <= start) return {
		unchanged: false,
		lines: [],
		newOffset: start,
		size,
		mtimeMs,
		reset
	};
	const toRead = Math.min(size - start, MAX_READ_BYTES);
	const buf = Buffer.allocUnsafe(toRead);
	const fd = openSync(filePath, "r");
	let bytesRead = 0;
	try {
		bytesRead = readSync(fd, buf, 0, toRead, start);
	} finally {
		closeSync(fd);
	}
	const slice = buf.subarray(0, bytesRead);
	const lastNl = slice.lastIndexOf(10);
	if (lastNl === -1) return {
		unchanged: false,
		lines: [],
		newOffset: start,
		size,
		mtimeMs,
		reset
	};
	return {
		unchanged: false,
		lines: slice.subarray(0, lastNl + 1).toString("utf8").split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.trim().length > 0),
		newOffset: start + lastNl + 1,
		size,
		mtimeMs,
		reset
	};
}
async function loadCursorIfFresh(sourceCtx, ckey, filePath, cutoffMs) {
	const prev = parseCursor(await sourceCtx.cursors.get(ckey));
	if (!prev && cutoffMs !== null) try {
		if (Math.trunc(statSync(filePath).mtimeMs) < cutoffMs) return { skip: true };
	} catch {
		return { skip: true };
	}
	return {
		skip: false,
		prev
	};
}
async function saveCursor(sourceCtx, ckey, cur) {
	await sourceCtx.cursors.set(ckey, JSON.stringify(cur));
}
const SECRET_KEYS = /* @__PURE__ */ new Set([
	"api_key",
	"apikey",
	"api-key",
	"token",
	"access_token",
	"auth_token",
	"secret",
	"secret_key",
	"client_secret",
	"password",
	"passwd",
	"pwd",
	"private_key"
]);
const SECRET_SUFFIXES = [
	"_api_key",
	"_apikey",
	"_token",
	"_secret",
	"_password",
	"_passwd"
];
function isPlaceholder(v) {
	const t = v.trim();
	if (t.length < 6) return true;
	if ([
		"[REDACTED:",
		"<",
		"${",
		"$"
	].some((p) => t.startsWith(p))) return true;
	return [
		"true",
		"false",
		"null",
		"none",
		"undefined",
		"empty"
	].includes(t.toLowerCase());
}
/** Idempotent 7-class secret redactor matching former Rust `redact_secrets`. */
function redactSecrets(input) {
	let count = 0;
	let s = input;
	s = s.replace(/-----BEGIN ([A-Z -]*PRIVATE KEY[A-Z -]*)-----[\s\S]*?(?:-----END \1-----|$)/g, () => {
		count++;
		return "[REDACTED:private_key]";
	});
	s = s.replace(/(?<![A-Za-z0-9_-])(Bearer\s+)([A-Za-z0-9_.+/=~-]{12,})/gi, (m, pfx, tok) => {
		if (tok.startsWith("[REDACTED:")) return m;
		count++;
		return `${pfx}[REDACTED:token]`;
	});
	s = s.replace(/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/g, () => {
		count++;
		return "[REDACTED:api_key]";
	});
	s = s.replace(/(?<![A-Za-z0-9_-])(?:github_pat_|ghp_|gho_|ghs_)[A-Za-z0-9_]{12,}/g, () => {
		count++;
		return "[REDACTED:github_token]";
	});
	s = s.replace(/(?<![A-Za-z0-9_-])AKIA[A-Z0-9]{16}(?![A-Za-z0-9])/g, () => {
		count++;
		return "[REDACTED:aws_key]";
	});
	s = s.replace(/([A-Za-z_][A-Za-z0-9_-]*)("?\s*[:=]\s*)(["']?)([^"'\s,;)\]}]+)\3/g, (m, key, sep, quote, val) => {
		const k = key.toLowerCase();
		if (!(SECRET_KEYS.has(k) || SECRET_SUFFIXES.some((sfx) => k.endsWith(sfx))) || isPlaceholder(val)) return m;
		count++;
		return `${key}${sep}${quote}[REDACTED:secret]${quote}`;
	});
	return {
		text: s,
		count
	};
}
function redactAndCount(text, enabled, report) {
	if (!enabled) return text;
	const res = redactSecrets(text);
	report.redacted += res.count;
	return res.text;
}
function buildMeta(provider, sessionId, turnKind, cwd, title, model) {
	const obj = {
		provider,
		session_id: sessionId,
		turn_kind: turnKind
	};
	if (cwd) obj.cwd = cwd;
	if (title) obj.title = title;
	if (model) obj.model = model;
	return JSON.stringify(obj);
}
function makeEvent(provider, sessionId, extSuffix, channel, sender, content, tags, ts, turnKind, cur, model) {
	return {
		external_id: `${provider}:${sessionId}:${extSuffix}`,
		source_type: SOURCE_TYPE,
		source_channel: channel,
		sender,
		content_text: content,
		media_paths: [],
		tags: [...tags],
		occurred_at: ts,
		metadata: buildMeta(provider, sessionId, turnKind, cur.cwd, cur.ai_title, model),
		canonical_channel: `${provider}:${sessionId}`,
		content_kind: "message",
		sub_group: provider
	};
}
function flushTools(provider, cur, channel, tags, out) {
	if (cur.pending_tools.length === 0) return;
	const summary = formatToolSummary(cur.pending_tools);
	const anchor = cur.pending_anchor ?? "tools";
	const ts = cur.pending_ts ?? nowShanghaiRfc3339();
	out.push(makeEvent(provider, cur.session_id, `${anchor}:tools`, channel, provider, summary, tags, ts, "tools", cur));
	cur.pending_tools = [];
	cur.pending_anchor = null;
	cur.pending_ts = null;
}
async function ingestCandidates(sourceCtx, candidates, report) {
	if (candidates.length === 0) return;
	const ids = candidates.map((c) => c.external_id).filter((id) => Boolean(id));
	const existing = new Set(ids.length > 0 ? await sourceCtx.bridge.existingExternalIds(SOURCE_TYPE, ids) : []);
	const seen = /* @__PURE__ */ new Set();
	const toIngest = [];
	for (const c of candidates) {
		const ext = c.external_id ?? "";
		if (ext && (existing.has(ext) || seen.has(ext))) report.skipped++;
		else {
			if (ext) seen.add(ext);
			toIngest.push(c);
		}
	}
	if (toIngest.length === 0) return;
	const res = await sourceCtx.ingest(toIngest, { mode: "append" });
	report.inserted += res.inserted;
	report.skipped += res.skipped;
	report.redacted += res.redacted ?? 0;
	report.self_skipped += res.self_skipped ?? 0;
}
// src/index.ts
const execFileAsync = promisify(execFile);
const name = "mirro-agent-provider-antigravity";
const inject = ["mirro"];
const PROVIDER = "antigravity";
function locateUiDir() {
	const here = dirname(fileURLToPath(import.meta.url));
	return resolve(here, "..", "ui");
}
function orcaDataDir() {
	if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "orca", "agy-sessions");
	if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "orca", "agy-sessions");
	return join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "orca", "agy-sessions");
}
function standaloneDir() {
	return join(homedir(), ".gemini", "antigravity");
}
function orcaRoots() {
	const orcaRoot = orcaDataDir();
	if (!existsSync(orcaRoot)) return [];
	try {
		return readdirSync(orcaRoot).map((name) => join(orcaRoot, name)).filter((p) => existsSync(join(p, "brain"))).sort();
	} catch {
		return [];
	}
}
function defaultAntigravityRoots() {
	const roots = [];
	const standalone = standaloneDir();
	if (existsSync(join(standalone, "brain"))) roots.push(standalone);
	roots.push(...orcaRoots());
	return roots;
}
function parseCustomDirs(customPaths, providerConfig) {
	const raw = providerConfig?.custom_dirs;
	const fromCfg = Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : typeof raw === "string" ? raw.split(/\r?\n|,/) : [];
	return [...new Set([...customPaths ?? [], ...fromCfg].map((s) => s.trim()).filter(Boolean).map(expandTilde))];
}
function resolveRoots(customPaths, providerConfig) {
	const custom = parseCustomDirs(customPaths, providerConfig);
	if (custom.length > 0) return custom.filter((r) => existsSync(join(r, "brain")));
	const enableDefault = providerConfig?.enable_default_root !== false;
	const enableOrca = providerConfig?.enable_orca_root !== false;
	const roots = [];
	const standalone = standaloneDir();
	if (enableDefault && existsSync(join(standalone, "brain"))) roots.push(standalone);
	if (enableOrca) roots.push(...orcaRoots());
	return [...new Set(roots)];
}
async function detectSqliteEngine() {
	try {
		if ((await import("node:sqlite")).DatabaseSync) return "node:sqlite";
	} catch {}
	if (existsSync("/usr/bin/sqlite3")) return "sqlite3-cli";
	try {
		await execFileAsync("sqlite3", ["--version"], { timeout: 2e3 });
		return "sqlite3-cli";
	} catch {
		return "unavailable";
	}
}
function collectTranscripts(root) {
	const brainDir = join(root, "brain");
	if (!existsSync(brainDir)) return [];
	const out = [];
	try {
		for (const cid of readdirSync(brainDir)) {
			const tr = join(brainDir, cid, ".system_generated", "logs", "transcript.jsonl");
			if (existsSync(tr) && statSync(tr).isFile()) out.push({
				cid,
				path: tr
			});
		}
	} catch {
		return [];
	}
	out.sort((a, b) => a.cid.localeCompare(b.cid));
	return out;
}
function fileUriToPath(uri) {
	const t = uri.trim();
	if (!t) return null;
	let rest = t;
	if (t.startsWith("file://localhost/")) rest = `/${t.slice(17)}`;
	else if (t.startsWith("file://")) rest = t.slice(7);
	let dec = rest;
	try {
		dec = decodeURIComponent(rest);
	} catch {}
	if (/^\/[A-Za-z]:/.test(dec)) dec = dec.slice(1);
	return dec.trim() ? dec : null;
}
function encodeSqliteUriPath(filePath) {
	const raw = filePath.replace(/\\/g, "/");
	return (raw.startsWith("/") ? "" : "/") + raw.replace(/%/g, "%25").replace(/\?/g, "%3F").replace(/#/g, "%23").replace(/ /g, "%20");
}
async function loadSummariesMap(root) {
	const map = /* @__PURE__ */ new Map();
	const dbPath = join(root, "conversation_summaries.db");
	if (!existsSync(dbPath)) return map;
	const sql = "SELECT conversation_id, COALESCE(title,''), COALESCE(workspace_uris,'[]'), COALESCE(parent_conversation_id,''), COALESCE(nesting_depth,0) FROM conversation_summaries";
	const uri = `file:${encodeSqliteUriPath(dbPath)}?immutable=1`;
	try {
		const mod = await import("node:sqlite");
		if (mod.DatabaseSync) {
			const db = new mod.DatabaseSync(uri, { readOnly: true });
			try {
				const rows = db.prepare("SELECT conversation_id, COALESCE(title,'') AS title, COALESCE(workspace_uris,'[]') AS workspace_uris, COALESCE(parent_conversation_id,'') AS parent_conversation_id, COALESCE(nesting_depth,0) AS nesting_depth FROM conversation_summaries").all();
				for (const r of rows) {
					const cid = typeof r.conversation_id === "string" ? r.conversation_id : "";
					if (!cid) continue;
					let uris = [];
					try {
						const parsed = JSON.parse(typeof r.workspace_uris === "string" ? r.workspace_uris : "[]");
						if (Array.isArray(parsed)) uris = parsed.filter((x) => typeof x === "string");
					} catch {
						uris = [];
					}
					map.set(cid, {
						title: typeof r.title === "string" ? r.title : "",
						workspace_uris: uris,
						parent_conversation_id: typeof r.parent_conversation_id === "string" ? r.parent_conversation_id : "",
						nesting_depth: typeof r.nesting_depth === "number" ? r.nesting_depth : 0
					});
				}
				return map;
			} finally {
				db.close();
			}
		}
	} catch {}
	try {
		const sqliteBin = existsSync("/usr/bin/sqlite3") ? "/usr/bin/sqlite3" : "sqlite3";
		const { stdout } = await execFileAsync(sqliteBin, [
			"-readonly",
			"-json",
			dbPath,
			sql
		], { timeout: 5e3 });
		const rows = JSON.parse(stdout || "[]");
		for (const r of rows) {
			const vals = Object.values(r);
			const cid = typeof r.conversation_id === "string" ? r.conversation_id : String(vals[0] ?? "");
			if (!cid) continue;
			const title = typeof vals[1] === "string" ? vals[1] : "";
			let uris = [];
			try {
				const parsed = JSON.parse(typeof vals[2] === "string" ? vals[2] : "[]");
				if (Array.isArray(parsed)) uris = parsed.filter((x) => typeof x === "string");
			} catch {
				uris = [];
			}
			map.set(cid, {
				title,
				workspace_uris: uris,
				parent_conversation_id: typeof vals[3] === "string" ? vals[3] : "",
				nesting_depth: typeof vals[4] === "number" ? vals[4] : 0
			});
		}
	} catch {}
	return map;
}
function selectWorkspace(uris, mirroRoot, exclude, dshHome) {
	let chosen = null;
	let hitExcluded = false;
	for (const u of uris) {
		const p = fileUriToPath(u);
		if (!p) continue;
		if (isExcludedPath(p, mirroRoot, exclude, dshHome)) {
			hitExcluded = true;
			continue;
		}
		const norm = p.replace(/\\/g, "/").toLowerCase();
		if (norm.includes("/orca/chat-scratch/") || norm.endsWith("/orca/chat-scratch")) continue;
		if (!chosen) chosen = p;
	}
	return {
		chosen,
		hitExcluded
	};
}
function summarizeAgyTool(name, args, redact) {
	let redacted = 0;
	const obj = args && typeof args === "object" ? args : null;
	const get = (k) => {
		const v = obj?.[k];
		return typeof v === "string" && v.trim() ? v.trim() : null;
	};
	if (name === "run_command") {
		const sum = get("toolSummary");
		if (sum) return {
			text: `run \`${truncateInline(sum, 40)}\``,
			redacted
		};
		const cmd = get("CommandLine");
		if (cmd) {
			if (redact) {
				const r = redactSecrets(cmd);
				redacted += r.count;
				return {
					text: `run \`${truncateInline(r.text, 40)}\``,
					redacted
				};
			}
			return {
				text: `run \`${truncateInline(cmd, 40)}\``,
				redacted
			};
		}
		return {
			text: "run_command",
			redacted
		};
	}
	if (name === "read_file" || name === "edit_file" || name === "write_file") {
		const p = get("Path");
		return {
			text: p ? `${name} ${fileUriToPath(p) ? p.replace(/^.*[\\/]/, "") : p}` : name,
			redacted
		};
	}
	if (name === "search_web") {
		const q = get("query");
		return {
			text: q ? `search_web \`${truncateInline(q, 30)}\`` : "search_web",
			redacted
		};
	}
	if (name === "invoke_subagent") {
		const role = get("Role");
		return {
			text: role ? `subagent:${role}` : "invoke_subagent",
			redacted
		};
	}
	if (name === "manage_task") {
		const act = get("Action");
		return {
			text: act ? `manage_task:${act}` : "manage_task",
			redacted
		};
	}
	return {
		text: name,
		redacted
	};
}
function createAntigravityProvider(uiDir = locateUiDir()) {
	return {
		id: PROVIDER,
		pkg: "@mirro/agent-provider-antigravity",
		version: "0.1.0",
		title: "Antigravity",
		description: "读取 ~/.gemini/antigravity 与 Orca 会话 transcript.jsonl，自动关联 SQLite 工作区与标题。",
		badge: "A",
		accentColor: "#34C759",
		origin: "official",
		defaultEnabled: true,
		ui: {
			mode: "custom",
			uiDir,
			entry: "index.html"
		},
		defaultDirs: () => defaultAntigravityRoots(),
		detect: async ({ customPaths, providerConfig }) => {
			const roots = resolveRoots(customPaths, providerConfig);
			if (roots.length === 0) return {
				detected: false,
				session_files: 0,
				paths: []
			};
			const seen = /* @__PURE__ */ new Set();
			for (const r of roots) for (const item of collectTranscripts(r)) seen.add(item.cid);
			return {
				detected: true,
				session_files: seen.size,
				paths: roots
			};
		},
		pull: async (pCtx) => {
			const roots = resolveRoots(pCtx.customPaths, pCtx.providerConfig);
			const seen = /* @__PURE__ */ new Set();
			for (const root of roots) {
				if (pCtx.signal.aborted) {
					pCtx.report.cancelled = true;
					return;
				}
				const summaries = await loadSummariesMap(root);
				for (const { cid, path: trPath } of collectTranscripts(root)) {
					if (pCtx.signal.aborted) {
						pCtx.report.cancelled = true;
						return;
					}
					if (seen.has(cid)) continue;
					seen.add(cid);
					const summary = summaries.get(cid);
					if (summary && !pCtx.config.include_subagents && (summary.nesting_depth > 0 || summary.parent_conversation_id)) continue;
					const ckey = cursorKey(PROVIDER, trPath);
					const loaded = await loadCursorIfFresh(pCtx.sourceCtx, ckey, trPath, pCtx.cutoffMs);
					if (loaded.skip) continue;
					try {
						const read = readIncrementalLines(trPath, loaded.prev);
						if (read.unchanged) continue;
						pCtx.report.files_scanned = (pCtx.report.files_scanned ?? 0) + 1;
						pCtx.report.conversations++;
						const cur = read.reset || !loaded.prev ? emptyCursor(trPath, cid) : { ...loaded.prev };
						cur.path = trPath;
						cur.byte_offset = read.newOffset;
						cur.size = read.size;
						cur.mtime_ms = read.mtimeMs;
						cur.session_id = cid;
						cur.last_sync_at = nowShanghaiRfc3339();
						if (summary) {
							if (summary.title.trim()) cur.ai_title = summary.title.trim();
							const ws = selectWorkspace(summary.workspace_uris, pCtx.mirroRoot, pCtx.config.exclude_paths, pCtx.dshHome);
							if (ws.hitExcluded) {
								pCtx.report.self_skipped++;
								await saveCursor(pCtx.sourceCtx, ckey, cur);
								continue;
							}
							if (ws.chosen) cur.cwd = ws.chosen;
						}
						if (read.lines.length === 0) {
							await saveCursor(pCtx.sourceCtx, ckey, cur);
							continue;
						}
						const records = [];
						let selfSess = false;
						for (const line of read.lines) try {
							const parsed = JSON.parse(line);
							if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
							const rec = parsed;
							if (rec.type === "USER_INPUT" && rec.source === "USER_EXPLICIT") {
								cur.has_user_input = true;
								if (typeof rec.content === "string" && isMirroPrompt(rec.content)) selfSess = true;
							}
							records.push(rec);
						} catch {
							continue;
						}
						if (selfSess) {
							pCtx.report.self_skipped++;
							await saveCursor(pCtx.sourceCtx, ckey, cur);
							continue;
						}
						if (!summary && !pCtx.config.include_subagents && !cur.has_user_input) {
							await saveCursor(pCtx.sourceCtx, ckey, cur);
							continue;
						}
						const ch = projectChannel(PROVIDER, cur.cwd);
						const tags = ["#Agent会话", pCtx.categoryTagFor(ch)];
						const out = [];
						for (let idx = 0; idx < records.length; idx++) {
							const rec = records[idx];
							const status = typeof rec.status === "string" ? rec.status : "";
							if (status === "RUNNING") continue;
							const rtype = typeof rec.type === "string" ? rec.type : "";
							const src = typeof rec.source === "string" ? rec.source : "";
							const step = typeof rec.step_index === "number" ? String(rec.step_index) : `l${idx}`;
							const ts = normalizeTimestamp(typeof rec.created_at === "string" ? rec.created_at : null);
							if (rtype === "USER_INPUT" && src === "USER_EXPLICIT") {
								const raw = typeof rec.content === "string" ? rec.content.trim() : "";
								if (!raw) continue;
								if (isMirroPrompt(raw)) {
									pCtx.report.self_skipped++;
									continue;
								}
								flushTools(PROVIDER, cur, ch, tags, out);
								const body = truncateText(redactAndCount(raw, pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
								out.push(makeEvent(PROVIDER, cid, step, ch, "user", body, tags, ts, "user", cur));
							} else if (rtype === "PLANNER_RESPONSE" && src === "MODEL") {
								const tools = [];
								if (pCtx.config.depth !== "dialogue_only" && Array.isArray(rec.tool_calls)) for (const tc of rec.tool_calls) {
									if (!tc || typeof tc !== "object") continue;
									const tObj = tc;
									const sum = summarizeAgyTool(typeof tObj.name === "string" ? tObj.name : "tool", tObj.args, pCtx.config.redact_secrets);
									pCtx.report.redacted += sum.redacted;
									tools.push(sum.text);
								}
								const raw = typeof rec.content === "string" ? rec.content.trim() : "";
								if (raw) {
									flushTools(PROVIDER, cur, ch, tags, out);
									let body = truncateText(redactAndCount(raw, pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
									if (tools.length > 0) body += `\n\n${formatToolSummary(tools)}`;
									out.push(makeEvent(PROVIDER, cid, step, ch, PROVIDER, body, tags, ts, "assistant", cur, typeof rec.model === "string" ? rec.model : null));
								} else if (tools.length > 0) {
									if (!cur.pending_anchor) {
										cur.pending_anchor = step;
										cur.pending_ts = ts;
									}
									cur.pending_tools.push(...tools);
								}
							} else if (rtype === "GENERIC" && src === "MODEL" && pCtx.config.depth !== "dialogue_only" && (status === "ERROR" || typeof rec.exit_code === "number" && rec.exit_code !== 0)) {
								const raw = typeof rec.error === "string" && rec.error.trim() || typeof rec.content === "string" && rec.content.trim() || "";
								if (!raw) continue;
								const limit = pCtx.config.depth === "with_error_excerpt" ? 500 : 160;
								const short = truncateInline(redactAndCount(raw, pCtx.config.redact_secrets, pCtx.report), limit);
								if (short) {
									flushTools(PROVIDER, cur, ch, tags, out);
									const exitTag = typeof rec.exit_code === "number" && rec.exit_code !== 0 ? `(exit ${rec.exit_code}) ` : "";
									out.push(makeEvent(PROVIDER, cid, `${step}:err`, ch, "tool", `[工具错误] ${exitTag}${short}`, tags, ts, "error", cur));
								}
							} else if (rtype === "ERROR_MESSAGE" && src === "SYSTEM" && pCtx.config.depth !== "dialogue_only") {
								const raw = typeof rec.error === "string" ? rec.error.trim() : "";
								if (!raw) continue;
								const short = truncateInline(redactAndCount(raw, pCtx.config.redact_secrets, pCtx.report), 200);
								if (short) {
									flushTools(PROVIDER, cur, ch, tags, out);
									out.push(makeEvent(PROVIDER, cid, `${step}:err`, ch, "system", `[错误] ${short}`, tags, ts, "error", cur));
								}
							}
						}
						flushTools(PROVIDER, cur, ch, tags, out);
						await ingestCandidates(pCtx.sourceCtx, out, pCtx.report);
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						pCtx.onProgress({
							conversation: ch,
							message: `已扫描 Antigravity 会话（${pCtx.report.files_scanned ?? 0} 个文件）`,
							inserted: pCtx.report.inserted,
							skipped: pCtx.report.skipped
						});
					} catch (err) {
						pCtx.report.errors.push(`antigravity ${cid}: ${err instanceof Error ? err.message : String(err)}`);
					}
				}
			}
		},
		rpc: {
			getInfo: async (_ctx, _params, providerConfig) => {
				const engine = await detectSqliteEngine();
				const standalone = standaloneDir();
				const orcaList = orcaRoots();
				const standaloneCount = existsSync(join(standalone, "brain")) ? collectTranscripts(standalone).length : 0;
				let orcaCount = 0;
				for (const r of orcaList) orcaCount += collectTranscripts(r).length;
				return {
					engine,
					defaultRoot: {
						path: standalone,
						exists: existsSync(join(standalone, "brain")),
						sessions: standaloneCount
					},
					orcaRoot: {
						path: orcaDataDir(),
						exists: orcaList.length > 0,
						roots: orcaList.length,
						sessions: orcaCount
					},
					enable_default_root: providerConfig.enable_default_root !== false,
					enable_orca_root: providerConfig.enable_orca_root !== false,
					custom_dirs: Array.isArray(providerConfig.custom_dirs) ? providerConfig.custom_dirs : []
				};
			},
			saveSettings: async (_ctx, params) => {
				const custom_dirs = Array.isArray(params.custom_dirs) ? params.custom_dirs.filter((x) => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()) : [];
				return {
					ok: true,
					__saveConfig: {
						enable_default_root: params.enable_default_root !== false,
						enable_orca_root: params.enable_orca_root !== false,
						custom_dirs
					}
				};
			}
		}
	};
}
function apply(ctx) {
	ctx.effect(() => ctx.mirro.agentSessions.register(createAntigravityProvider()), "mirro-agent-provider:antigravity");
}
export { PROVIDER, apply, collectTranscripts, createAntigravityProvider, defaultAntigravityRoots, fileUriToPath, inject, loadSummariesMap, name };
