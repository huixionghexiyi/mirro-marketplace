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
const name = "mirro-agent-provider-codex";
const inject = ["mirro"];
const PROVIDER = "codex";
function defaultCodexDir() {
	return join(homedir(), ".codex", "sessions");
}
function parseDirList(customPaths, providerConfig) {
	const fromCfgRaw = providerConfig?.custom_dirs;
	const fromCfg = Array.isArray(fromCfgRaw) ? fromCfgRaw.filter((x) => typeof x === "string") : typeof fromCfgRaw === "string" ? fromCfgRaw.split(/\r?\n|,/) : [];
	const merged = [...customPaths ?? [], ...fromCfg].map((s) => s.trim()).filter(Boolean);
	const list = merged.length > 0 ? merged.map(expandTilde) : [defaultCodexDir()];
	return [...new Set(list.filter((d) => d && existsSync(d)))];
}
function collectCodexFiles(root) {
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
			if (st.isDirectory()) walk(full);
			else if (name.endsWith(".jsonl")) out.push(full);
		}
	};
	walk(root);
	out.sort();
	return out;
}
function extractCodexText(content) {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const item of content) {
		if (!item || typeof item !== "object") continue;
		const obj = item;
		if ((obj.type === "input_text" || obj.type === "output_text" || obj.type === "text") && typeof obj.text === "string" && obj.text.trim()) parts.push(obj.text.trim());
	}
	return parts.join("\n");
}
function summarizeCodexTool(payload, redact) {
	let redacted = 0;
	const name = typeof payload.name === "string" ? payload.name : String(payload.type ?? "tool");
	let argSnippet = "";
	const rawArgs = payload.arguments ?? payload.input ?? payload.command;
	if (typeof rawArgs === "string" && rawArgs.trim()) {
		const cleaned = redact ? redactSecrets(rawArgs.trim()) : {
			text: rawArgs.trim(),
			count: 0
		};
		redacted += cleaned.count;
		argSnippet = truncateInline(cleaned.text, 40);
	} else if (Array.isArray(rawArgs)) {
		const joined = rawArgs.map(String).join(" ");
		const cleaned = redact ? redactSecrets(joined) : {
			text: joined,
			count: 0
		};
		redacted += cleaned.count;
		argSnippet = truncateInline(cleaned.text, 40);
	}
	return {
		text: argSnippet ? `${name} \`${argSnippet}\`` : name,
		redacted
	};
}
function createCodexProvider() {
	return {
		id: PROVIDER,
		pkg: "@mirro/agent-provider-codex",
		version: "0.1.0",
		title: "Codex CLI",
		description: "增量读取 ~/.codex/sessions/**/*.jsonl 对话、工具调用与错误输出。",
		badge: "X",
		accentColor: "#007AFF",
		origin: "official",
		defaultEnabled: true,
		ui: { mode: "schema" },
		configSchema: [{
			key: "custom_dirs",
			label: "自定义 Sessions 目录（每行一个，留空使用 ~/.codex/sessions）",
			type: "textarea",
			placeholder: "~/.codex/sessions",
			default: ""
		}, {
			key: "skip_developer",
			label: "跳过 developer / system 系统指令",
			type: "boolean",
			default: true
		}],
		defaultDirs: () => [defaultCodexDir()],
		detect: async ({ customPaths, providerConfig }) => {
			const dirs = parseDirList(customPaths, providerConfig);
			if (dirs.length === 0) return {
				detected: false,
				session_files: 0,
				paths: []
			};
			let count = 0;
			for (const d of dirs) count += collectCodexFiles(d).length;
			return {
				detected: true,
				session_files: count,
				paths: dirs
			};
		},
		pull: async (pCtx) => {
			const dirs = parseDirList(pCtx.customPaths, pCtx.providerConfig);
			const skipDeveloper = pCtx.providerConfig?.skip_developer !== false;
			for (const dir of dirs) for (const filePath of collectCodexFiles(dir)) {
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
					let activeModel = null;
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
						const payload = rec.payload && typeof rec.payload === "object" ? rec.payload : {};
						if (rec.type === "session_meta") {
							const sid = typeof payload.session_id === "string" ? payload.session_id : typeof payload.id === "string" ? payload.id : "";
							if (sid) cur.session_id = sid;
							if (typeof payload.cwd === "string" && payload.cwd && !cur.cwd) cur.cwd = payload.cwd;
						} else if (rec.type === "turn_context") {
							if (typeof payload.cwd === "string" && payload.cwd && !cur.cwd) cur.cwd = payload.cwd;
							if (typeof payload.model === "string" && payload.model) activeModel = payload.model;
						} else if (rec.type === "response_item" && payload.type === "message" && payload.role === "user") {
							if (isMirroPrompt(extractCodexText(payload.content))) selfSess = true;
						}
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
						const payload = rec.payload && typeof rec.payload === "object" ? rec.payload : {};
						if (rec.type === "turn_context" && typeof payload.model === "string" && payload.model) {
							activeModel = payload.model;
							continue;
						}
						if (rec.type !== "response_item") continue;
						const ptype = typeof payload.type === "string" ? payload.type : "";
						const ts = normalizeTimestamp(typeof rec.timestamp === "string" ? rec.timestamp : null);
						const suffix = typeof rec.ordinal === "number" ? `o${rec.ordinal}` : typeof payload.id === "string" && payload.id ? payload.id : `l${idx}`;
						if (ptype === "message") {
							const role = typeof payload.role === "string" ? payload.role : "";
							if (skipDeveloper && role !== "user" && role !== "assistant") continue;
							if (!role) continue;
							const raw = extractCodexText(payload.content);
							if (!raw) continue;
							if (role === "user" && isMirroPrompt(raw)) {
								pCtx.report.self_skipped++;
								continue;
							}
							flushTools(PROVIDER, cur, ch, tags, out);
							const body = truncateText(redactAndCount(raw, pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
							if (role === "user") cur.has_user_input = true;
							out.push(makeEvent(PROVIDER, cur.session_id, suffix, ch, role === "user" ? "user" : role === "assistant" ? PROVIDER : role, body, tags, ts, role, cur, role === "assistant" ? activeModel : null));
						} else if ((ptype === "function_call" || ptype === "custom_tool_call" || ptype === "local_shell_call") && pCtx.config.depth !== "dialogue_only") {
							const sum = summarizeCodexTool(payload, pCtx.config.redact_secrets);
							pCtx.report.redacted += sum.redacted;
							if (!cur.pending_anchor) {
								cur.pending_anchor = suffix;
								cur.pending_ts = ts;
							}
							cur.pending_tools.push(sum.text);
						} else if ((ptype === "function_call_output" || ptype === "custom_tool_call_output") && pCtx.config.depth !== "dialogue_only") {
							const rawOut = typeof payload.output === "string" ? payload.output : "";
							if (/error|exception|failed|exit code [1-9]/i.test(rawOut)) {
								const limit = pCtx.config.depth === "with_error_excerpt" ? 500 : 180;
								const short = truncateInline(redactAndCount(rawOut, pCtx.config.redact_secrets, pCtx.report), limit);
								if (short) {
									flushTools(PROVIDER, cur, ch, tags, out);
									out.push(makeEvent(PROVIDER, cur.session_id, `${suffix}:err`, ch, "tool", `[工具错误] ${short}`, tags, ts, "error", cur));
								}
							}
						}
					}
					flushTools(PROVIDER, cur, ch, tags, out);
					await ingestCandidates(pCtx.sourceCtx, out, pCtx.report);
					await saveCursor(pCtx.sourceCtx, ckey, cur);
					pCtx.onProgress({
						conversation: ch,
						message: `已扫描 Codex 会话（${pCtx.report.files_scanned ?? 0} 个文件）`,
						inserted: pCtx.report.inserted,
						skipped: pCtx.report.skipped
					});
				} catch (err) {
					pCtx.report.errors.push(`codex ${pathBasename(filePath)}: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
		}
	};
}
function apply(ctx) {
	ctx.effect(() => ctx.mirro.agentSessions.register(createCodexProvider()), "mirro-agent-provider:codex");
}
export { PROVIDER, apply, collectCodexFiles, createCodexProvider, defaultCodexDir, inject, name };
