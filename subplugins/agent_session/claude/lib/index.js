import { closeSync, existsSync, openSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, normalize, resolve } from "node:path";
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
function fileStem(filePath) {
	const b = basename(filePath);
	const dot = b.lastIndexOf(".");
	return dot > 0 ? b.slice(0, dot) : b;
}
// src/index.ts
const name = "mirro-agent-provider-claude";
const inject = ["mirro"];
const PROVIDER = "claude";
function defaultClaudeDir() {
	return join(homedir(), ".claude", "projects");
}
function parseDirList(customPaths, providerConfig) {
	const fromCfgRaw = providerConfig?.custom_dirs;
	const fromCfg = Array.isArray(fromCfgRaw) ? fromCfgRaw.filter((x) => typeof x === "string") : typeof fromCfgRaw === "string" ? fromCfgRaw.split(/\r?\n|,/) : [];
	const merged = [...customPaths ?? [], ...fromCfg].map((s) => s.trim()).filter(Boolean);
	const list = merged.length > 0 ? merged.map(expandTilde) : [defaultClaudeDir()];
	return [...new Set(list.filter((d) => d && existsSync(d)))];
}
function collectClaudeFiles(root, includeSubagents) {
	const out = [];
	const walk = (dir) => {
		let entries;
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const name of entries) {
			const full = join(dir, name);
			let st;
			try {
				st = statSync(full);
			} catch {
				continue;
			}
			if (st.isDirectory()) {
				if (name === "tool-results" || name === "memory") continue;
				if (name === "subagents" && !includeSubagents) continue;
				walk(full);
			} else if (name.endsWith(".jsonl")) out.push(full);
		}
	};
	walk(root);
	out.sort();
	return out;
}
function extractUserText(rec) {
	const content = rec.message?.content ?? rec.content;
	if (typeof content === "string") return content.trim();
	if (Array.isArray(content)) return content.filter((b) => Boolean(b && typeof b === "object" && b.type === "text")).map((b) => typeof b.text === "string" ? b.text.trim() : "").filter(Boolean).join("\n");
	return "";
}
function isOnlyToolResultBlocks(rec) {
	const content = rec.message?.content;
	return Array.isArray(content) && content.length > 0 && content.every((b) => b && typeof b === "object" && b.type === "tool_result");
}
function extractToolResultError(rec) {
	const content = rec.message?.content;
	if (!Array.isArray(content)) return null;
	const parts = [];
	for (const b of content) {
		if (!b || typeof b !== "object") continue;
		const obj = b;
		if (obj.type !== "tool_result" || obj.is_error !== true) continue;
		if (typeof obj.content === "string" && obj.content.trim()) parts.push(obj.content.trim());
		else if (Array.isArray(obj.content)) {
			const txt = obj.content.map((it) => it && typeof it === "object" && typeof it.text === "string" ? it.text.trim() : "").filter(Boolean).join(" ");
			if (txt) parts.push(txt);
		}
	}
	return parts.length > 0 ? parts.join(" | ") : null;
}
function summarizeClaudeTool(name, input, redact) {
	let redacted = 0;
	const obj = input && typeof input === "object" ? input : null;
	const get = (k) => {
		const v = obj?.[k];
		return typeof v === "string" && v.trim() ? v.trim() : null;
	};
	if (name === "Read" || name === "Edit" || name === "Write") {
		const f = get("file_path");
		return {
			text: f ? `${name} ${pathBasename(f)}` : name,
			redacted
		};
	}
	if (name === "Bash") {
		let raw = get("description");
		if (!raw) {
			const cmd = get("command");
			if (cmd) {
				if (redact) {
					const r = redactSecrets(cmd);
					redacted += r.count;
					raw = truncateInline(r.text, 40);
				} else raw = truncateInline(cmd, 40);
			}
		}
		return {
			text: raw ? `Bash \`${raw}\`` : "Bash",
			redacted
		};
	}
	if (name === "TaskCreate") {
		const s = get("subject");
		return {
			text: s ? `TaskCreate ${truncateInline(s, 36)}` : "TaskCreate",
			redacted
		};
	}
	if (name === "TaskUpdate") {
		const id = get("taskId");
		const st = get("status");
		return {
			text: id && st ? `TaskUpdate ${id}:${st}` : "TaskUpdate",
			redacted
		};
	}
	if (name === "Skill") {
		const sk = get("skill");
		return {
			text: sk ? `Skill ${sk}` : "Skill",
			redacted
		};
	}
	if (name.startsWith("mcp__")) {
		const parts = name.split("__");
		return {
			text: `mcp:${parts[parts.length - 1] ?? name}`,
			redacted
		};
	}
	return {
		text: name,
		redacted
	};
}
function createClaudeProvider() {
	return {
		id: PROVIDER,
		pkg: "@mirro/agent-provider-claude",
		version: "0.1.0",
		title: "Claude Code",
		description: "读取 ~/.claude/projects/**/*.jsonl 对话、工具摘要、ai-title 与错误输出。",
		badge: "C",
		accentColor: "#FF7E5F",
		origin: "official",
		defaultEnabled: true,
		ui: { mode: "schema" },
		configSchema: [{
			key: "custom_dirs",
			label: "自定义扫描目录（每行一个，留空使用 ~/.claude/projects）",
			type: "textarea",
			placeholder: "~/.claude/projects",
			default: ""
		}, {
			key: "skip_meta",
			label: "跳过系统注入的 isMeta 消息",
			type: "boolean",
			default: true
		}],
		defaultDirs: () => [defaultClaudeDir()],
		detect: async ({ includeSubagents, customPaths, providerConfig }) => {
			const dirs = parseDirList(customPaths, providerConfig);
			if (dirs.length === 0) return {
				detected: false,
				session_files: 0,
				paths: []
			};
			let count = 0;
			for (const d of dirs) count += collectClaudeFiles(d, includeSubagents).length;
			return {
				detected: true,
				session_files: count,
				paths: dirs
			};
		},
		pull: async (pCtx) => {
			const dirs = parseDirList(pCtx.customPaths, pCtx.providerConfig);
			const skipMeta = pCtx.providerConfig?.skip_meta !== false;
			for (const dir of dirs) for (const filePath of collectClaudeFiles(dir, pCtx.config.include_subagents)) {
				if (pCtx.signal.aborted) {
					pCtx.report.cancelled = true;
					return;
				}
				const ckey = cursorKey(PROVIDER, filePath);
				const loaded = await loadCursorIfFresh(pCtx.sourceCtx, ckey, filePath, pCtx.cutoffMs);
				if (loaded.skip) continue;
				try {
					const read = readIncrementalLines(filePath, loaded.prev);
					if (read.unchanged) continue;
					pCtx.report.files_scanned = (pCtx.report.files_scanned ?? 0) + 1;
					pCtx.report.conversations++;
					const cur = read.reset || !loaded.prev ? emptyCursor(filePath, fileStem(filePath)) : { ...loaded.prev };
					cur.path = filePath;
					cur.byte_offset = read.newOffset;
					cur.size = read.size;
					cur.mtime_ms = read.mtimeMs;
					cur.last_sync_at = nowShanghaiRfc3339();
					if (!cur.session_id) cur.session_id = fileStem(filePath);
					if (read.lines.length === 0) {
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						continue;
					}
					const records = [];
					let selfSess = false;
					for (const line of read.lines) {
						let rec;
						try {
							const parsed = JSON.parse(line);
							if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
							rec = parsed;
						} catch {
							continue;
						}
						if (typeof rec.sessionId === "string" && rec.sessionId) cur.session_id = rec.sessionId;
						if (typeof rec.cwd === "string" && rec.cwd) {
							if (isExcludedPath(rec.cwd, pCtx.mirroRoot, pCtx.config.exclude_paths, pCtx.dshHome) || rec.entrypoint === "sdk-cli" && isUnderPath(rec.cwd, pCtx.mirroRoot)) selfSess = true;
							if (!cur.cwd) cur.cwd = rec.cwd;
						}
						if (rec.type === "ai-title" && typeof rec.aiTitle === "string" && rec.aiTitle.trim()) cur.ai_title = rec.aiTitle.trim();
						if (rec.type === "user" && rec.isMeta !== true && rec.toolUseResult === void 0 && rec.sourceToolUseID === void 0 && isMirroPrompt(extractUserText(rec))) selfSess = true;
						records.push(rec);
					}
					if (selfSess || cur.cwd && isExcludedPath(cur.cwd, pCtx.mirroRoot, pCtx.config.exclude_paths, pCtx.dshHome)) {
						pCtx.report.self_skipped++;
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						continue;
					}
					const ch = projectChannel(PROVIDER, cur.cwd);
					const tags = ["#Agent会话", pCtx.categoryTagFor(ch)];
					const out = [];
					for (let idx = 0; idx < records.length; idx++) {
						const rec = records[idx];
						const rtype = typeof rec.type === "string" ? rec.type : "";
						if (rtype !== "user" && rtype !== "assistant") continue;
						if (skipMeta && rec.isMeta === true) continue;
						if (!pCtx.config.include_subagents && rec.isSidechain === true) continue;
						if (typeof rec.cwd === "string" && isExcludedPath(rec.cwd, pCtx.mirroRoot, pCtx.config.exclude_paths, pCtx.dshHome)) {
							pCtx.report.self_skipped++;
							continue;
						}
						const uuid = typeof rec.uuid === "string" && rec.uuid ? rec.uuid : `line-${idx}`;
						const ts = normalizeTimestamp(typeof rec.timestamp === "string" ? rec.timestamp : null);
						if (rtype === "user") {
							if (rec.toolUseResult !== void 0 || rec.sourceToolUseID !== void 0 || isOnlyToolResultBlocks(rec)) {
								if (pCtx.config.depth !== "dialogue_only") {
									const err = extractToolResultError(rec);
									if (err) {
										const limit = pCtx.config.depth === "with_error_excerpt" ? 500 : 200;
										const short = truncateInline(redactAndCount(err, pCtx.config.redact_secrets, pCtx.report), limit);
										if (short) {
											flushTools(PROVIDER, cur, ch, tags, out);
											out.push(makeEvent(PROVIDER, cur.session_id, `${uuid}:err`, ch, "tool", `[工具错误] ${short}`, tags, ts, "error", cur));
										}
									}
								}
								continue;
							}
							const text = extractUserText(rec);
							if (!text) continue;
							if (isMirroPrompt(text)) {
								pCtx.report.self_skipped++;
								continue;
							}
							flushTools(PROVIDER, cur, ch, tags, out);
							const body = truncateText(redactAndCount(text, pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
							cur.has_user_input = true;
							out.push(makeEvent(PROVIDER, cur.session_id, uuid, ch, "user", body, tags, ts, "user", cur));
						} else {
							const msg = rec.message;
							const model = typeof msg?.model === "string" ? msg.model : null;
							const blocks = Array.isArray(msg?.content) ? msg.content : [];
							const texts = [];
							const tools = [];
							for (const b of blocks) {
								if (!b || typeof b !== "object") continue;
								const obj = b;
								if (obj.type === "text" && typeof obj.text === "string" && obj.text.trim()) texts.push(obj.text.trim());
								else if (obj.type === "tool_use" && pCtx.config.depth !== "dialogue_only") {
									const sum = summarizeClaudeTool(typeof obj.name === "string" ? obj.name : "tool", obj.input, pCtx.config.redact_secrets);
									pCtx.report.redacted += sum.redacted;
									tools.push(sum.text);
								}
							}
							if (texts.length > 0) {
								flushTools(PROVIDER, cur, ch, tags, out);
								let body = truncateText(redactAndCount(texts.join("\n\n"), pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
								if (tools.length > 0) body += `\n\n${formatToolSummary(tools)}`;
								out.push(makeEvent(PROVIDER, cur.session_id, uuid, ch, PROVIDER, body, tags, ts, "assistant", cur, model));
							} else if (tools.length > 0) {
								if (!cur.pending_anchor) {
									cur.pending_anchor = uuid;
									cur.pending_ts = ts;
								}
								cur.pending_tools.push(...tools);
							}
						}
					}
					flushTools(PROVIDER, cur, ch, tags, out);
					await ingestCandidates(pCtx.sourceCtx, out, pCtx.report);
					await saveCursor(pCtx.sourceCtx, ckey, cur);
					pCtx.onProgress({
						conversation: ch,
						message: `已扫描 Claude 会话（${pCtx.report.files_scanned ?? 0} 个文件）`,
						inserted: pCtx.report.inserted,
						skipped: pCtx.report.skipped
					});
				} catch (err) {
					pCtx.report.errors.push(`claude ${pathBasename(filePath)}: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
		}
	};
}
function apply(ctx) {
	ctx.effect(() => ctx.mirro.agentSessions.register(createClaudeProvider()), "mirro-agent-provider:claude");
}
export { PROVIDER, apply, collectClaudeFiles, createClaudeProvider, defaultClaudeDir, inject, name };
