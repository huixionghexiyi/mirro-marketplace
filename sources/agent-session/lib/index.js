import { homedir } from "node:os";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
// ../sdk/lib/index.js
var NamedRegistry = class {
	label;
	items = /* @__PURE__ */ new Map();
	constructor(label) {
		this.label = label;
	}
	register(item) {
		if (!item.id || item.id.trim() === "") throw new Error(`${this.label}: id must be a non-empty string`);
		if (this.items.has(item.id)) throw new Error(`${this.label}: duplicate registration for id "${item.id}"`);
		this.items.set(item.id, item);
		let disposed = false;
		return () => {
			if (disposed) return;
			disposed = true;
			if (this.items.get(item.id) === item) this.items.delete(item.id);
		};
	}
	list() {
		return [...this.items.values()];
	}
	get(id) {
		return this.items.get(id);
	}
};
function createSourceRegistry() {
	return new NamedRegistry("MirroSourceRegistry");
}
function createAgentSessionRegistry() {
	return new NamedRegistry("AgentSessionRegistry");
}
function createPromptRegistry() {
	return new NamedRegistry("MirroPromptRegistry");
}
/** Shared ingestion pipeline for local coding-agent session providers. */
const SOURCE_TYPE = "agent_session";
const MAX_EVENT_CHARS = 4e3;
const MAX_TOOL_SUMMARY_CHARS = 300;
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
function sanitizeExternalEvent(input, mirroRoot, cfg, dshHome) {
	if (isMirroPrompt(input.content_text)) return null;
	const ch = (input.source_channel ?? "").toLowerCase();
	if (ch.endsWith("mirro-memory") || ch.includes("mirro-memory/") || ch.includes("mirro-memory\\")) return null;
	if (input.metadata) try {
		const m = JSON.parse(input.metadata);
		for (const k of [
			"cwd",
			"workspace",
			"project_path"
		]) {
			const p = m[k];
			if (typeof p === "string" && isExcludedPath(p, mirroRoot, cfg.exclude_paths, dshHome)) return null;
		}
	} catch {}
	const red = cfg.redact_secrets ? redactSecrets(input.content_text) : {
		text: input.content_text,
		count: 0
	};
	const tags = Array.isArray(input.tags) ? [...input.tags] : [];
	if (!tags.includes("#Agent会话")) tags.unshift("#Agent会话");
	if (!tags.some((t) => t.startsWith("#") && t !== "#Agent会话")) tags.push("#工作");
	return {
		event: {
			...input,
			source_type: SOURCE_TYPE,
			content_text: truncateText(red.text, MAX_EVENT_CHARS),
			occurred_at: normalizeTimestamp(input.occurred_at),
			content_kind: input.content_kind ?? "message",
			tags
		},
		redacted: red.count
	};
}
function fileStem(filePath) {
	const b = basename(filePath);
	const dot = b.lastIndexOf(".");
	return dot > 0 ? b.slice(0, dot) : b;
}
/** Zero-code local presence probe for sub-plugin `mirro.probePaths` declarations. */
function probePathsExist(paths) {
	if (!paths || paths.length === 0) return false;
	for (const raw of paths) {
		if (!raw || typeof raw !== "string") continue;
		let expanded = raw.trim();
		if (!expanded) continue;
		if (expanded.startsWith("$XDG_DATA_HOME/")) {
			const xdg = process.env.XDG_DATA_HOME?.trim();
			if (!xdg) continue;
			expanded = resolve(xdg, expanded.slice(15));
		} else if (expanded.startsWith("%APPDATA%/") || expanded.startsWith("%APPDATA%\\")) {
			const appdata = process.env.APPDATA?.trim();
			if (!appdata) continue;
			expanded = resolve(appdata, expanded.slice(10));
		} else expanded = expandTilde(expanded);
		const wildcardIdx = expanded.search(/[*?]/);
		if (wildcardIdx !== -1) {
			const before = expanded.slice(0, wildcardIdx);
			const slashIdx = Math.max(before.lastIndexOf("/"), before.lastIndexOf("\\"));
			expanded = slashIdx > 0 ? before.slice(0, slashIdx) : "";
		}
		if (expanded && existsSync(expanded)) return true;
	}
	return false;
}
// src/declarative.ts
/** Declarative JSONL / JSON adapter engine for no-code agent session sub-plugins. */
const DEFAULT_USER_ROLES = /* @__PURE__ */ new Set([
	"user",
	"human",
	"input",
	"prompt",
	"1"
]);
const DEFAULT_ASSISTANT_ROLES = /* @__PURE__ */ new Set([
	"assistant",
	"ai",
	"model",
	"bot",
	"gemini",
	"claude",
	"2"
]);
/** Safe dot/index path getter supporting `$.a.b[0].c` syntax. */
function getByDotPath(obj, rawPath) {
	if (!obj || !rawPath) return void 0;
	const clean = rawPath.trim().replace(/^\$\.?/, "");
	if (!clean) return void 0;
	const parts = clean.split(".").map((p) => p.trim()).filter(Boolean);
	let cur = obj;
	for (const part of parts) {
		if (cur === null || cur === void 0 || typeof cur !== "object") return void 0;
		const m = /^([^\[\]]+)\[(\d+)\]$/.exec(part);
		if (m) {
			const next = cur[m[1]];
			if (!Array.isArray(next)) return void 0;
			cur = next[Number(m[2])];
		} else cur = cur[part];
	}
	return cur;
}
function extractTextValue(val) {
	if (typeof val === "string") return val.trim();
	if (typeof val === "number" || typeof val === "boolean") return String(val);
	if (Array.isArray(val)) return val.map((item) => {
		if (typeof item === "string") return item.trim();
		if (item && typeof item === "object") {
			const obj = item;
			if (typeof obj.text === "string") return obj.text.trim();
			if (typeof obj.content === "string") return obj.content.trim();
		}
		return "";
	}).filter(Boolean).join("\n");
	if (val && typeof val === "object") {
		const obj = val;
		if (typeof obj.text === "string") return obj.text.trim();
		if (typeof obj.content === "string") return obj.content.trim();
	}
	return "";
}
function wildcardToRegex(pattern) {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
	return new RegExp(`^${escaped}$`, "i");
}
function collectDeclarativeFiles(spec, overrideDirs) {
	const baseDirs = overrideDirs && overrideDirs.length > 0 ? overrideDirs : [spec.root_dir];
	const roots = [...new Set(baseDirs.map(expandTilde).filter((d) => d && existsSync(d)))];
	const defaultPat = spec.format === "json" ? "*.json" : "*.jsonl";
	const pat = spec.file_pattern?.trim() || defaultPat;
	const re = wildcardToRegex(pat.includes("/") ? basename(pat) : pat);
	const out = [];
	const walk = (dir, depth) => {
		if (depth > 8) return;
		let entries;
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = join(dir, entry);
			let st;
			try {
				st = statSync(full);
			} catch {
				continue;
			}
			if (st.isDirectory()) walk(full, depth + 1);
			else if (re.test(entry)) out.push(full);
		}
	};
	for (const r of roots) walk(r, 0);
	out.sort();
	return out;
}
function mapRole(rawRole, spec) {
	if (rawRole === void 0 || rawRole === null) return null;
	const r = String(rawRole).trim().toLowerCase();
	if (!r) return null;
	const userSet = spec.user_roles && spec.user_roles.length > 0 ? new Set(spec.user_roles.map((x) => x.toLowerCase())) : DEFAULT_USER_ROLES;
	const asstSet = spec.assistant_roles && spec.assistant_roles.length > 0 ? new Set(spec.assistant_roles.map((x) => x.toLowerCase())) : DEFAULT_ASSISTANT_ROLES;
	if (userSet.has(r)) return "user";
	if (asstSet.has(r)) return "assistant";
	return null;
}
function previewDeclarativeSpec(spec, sampleText, redact = true) {
	let raw = sampleText?.trim() ?? "";
	let source = raw ? "sample" : "none";
	let filePath;
	if (!raw && spec.root_dir) {
		const files = collectDeclarativeFiles(spec);
		if (files.length > 0) {
			filePath = files[files.length - 1];
			try {
				raw = readFileSync(filePath, "utf8").slice(0, 64e3);
				source = "file";
			} catch {
				raw = "";
			}
		}
	}
	if (!raw) return {
		items: [],
		source: "none",
		totalRedacted: 0
	};
	let records = [];
	if (spec.format === "json") try {
		const parsed = JSON.parse(raw);
		if (Array.isArray(parsed)) records = parsed;
		else if (spec.messages_path) {
			const arr = getByDotPath(parsed, spec.messages_path);
			if (Array.isArray(arr)) records = arr;
		} else if (parsed && typeof parsed === "object") records = [parsed];
	} catch {
		return {
			items: [],
			source,
			filePath,
			totalRedacted: 0
		};
	}
	else for (const line of raw.split(/\r?\n/)) {
		const t = line.trim();
		if (!t) continue;
		try {
			records.push(JSON.parse(t));
		} catch {}
	}
	let totalRedacted = 0;
	return {
		items: records.slice(0, 8).map((rec) => {
			const roleRaw = getByDotPath(rec, spec.role_path);
			const contentRaw = getByDotPath(rec, spec.content_path);
			const timeRaw = getByDotPath(rec, spec.time_path);
			const projRaw = getByDotPath(rec, spec.project_path);
			const sidRaw = getByDotPath(rec, spec.session_id_path);
			const text = extractTextValue(contentRaw);
			const red = redact && text ? redactSecrets(text) : {
				text,
				count: 0
			};
			totalRedacted += red.count;
			return {
				ok: Boolean(text && roleRaw !== void 0),
				role: roleRaw !== void 0 ? String(roleRaw) : "(未匹配)",
				project: projRaw !== void 0 ? String(projRaw) : "(未匹配)",
				session_id: sidRaw !== void 0 ? String(sidRaw) : "preview",
				occurred_at: normalizeTimestamp(typeof timeRaw === "string" || typeof timeRaw === "number" ? timeRaw : null),
				content_text: text ? truncateText(red.text, 500) : "(content_path 未命中)",
				redacted: red.count
			};
		}),
		source,
		filePath,
		totalRedacted
	};
}
function normalizeDeclarativeSpec(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Declarative provider spec must be an object");
	const o = raw;
	const id = typeof o.id === "string" ? o.id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_") : "";
	if (!id) throw new Error("Provider ID 不能为空");
	const title = typeof o.title === "string" && o.title.trim() ? o.title.trim() : id;
	const format = o.format === "json" ? "json" : "jsonl";
	const root_dir = typeof o.root_dir === "string" ? o.root_dir.trim() : "";
	if (!root_dir) throw new Error("root_dir 不能为空");
	const role_path = typeof o.role_path === "string" ? o.role_path.trim() : "";
	const content_path = typeof o.content_path === "string" ? o.content_path.trim() : "";
	if (!role_path || !content_path) throw new Error("role_path 和 content_path 不能为空");
	return {
		id,
		title,
		description: typeof o.description === "string" && o.description.trim() ? o.description.trim() : `声明式 ${format.toUpperCase()} 适配器：${root_dir}`,
		badge: typeof o.badge === "string" && o.badge.trim() ? o.badge.trim().slice(0, 2).toUpperCase() : title.slice(0, 2).toUpperCase(),
		accentColor: typeof o.accentColor === "string" && o.accentColor.trim() ? o.accentColor.trim() : "#FF9F0A",
		format,
		root_dir,
		file_pattern: typeof o.file_pattern === "string" && o.file_pattern.trim() ? o.file_pattern.trim() : void 0,
		messages_path: typeof o.messages_path === "string" && o.messages_path.trim() ? o.messages_path.trim() : void 0,
		role_path,
		content_path,
		time_path: typeof o.time_path === "string" && o.time_path.trim() ? o.time_path.trim() : void 0,
		project_path: typeof o.project_path === "string" && o.project_path.trim() ? o.project_path.trim() : void 0,
		session_id_path: typeof o.session_id_path === "string" && o.session_id_path.trim() ? o.session_id_path.trim() : void 0,
		user_roles: Array.isArray(o.user_roles) ? o.user_roles.filter((x) => typeof x === "string" && x.trim().length > 0) : void 0,
		assistant_roles: Array.isArray(o.assistant_roles) ? o.assistant_roles.filter((x) => typeof x === "string" && x.trim().length > 0) : void 0
	};
}
function createDeclarativeProvider(spec) {
	const providerId = spec.id;
	return {
		id: providerId,
		pkg: `@local/decl-${providerId}`,
		version: "1.0.0",
		title: spec.title,
		description: spec.description ?? `免代码声明式 ${spec.format.toUpperCase()} 适配器：${spec.root_dir}`,
		badge: spec.badge ?? spec.title.slice(0, 2).toUpperCase(),
		accentColor: spec.accentColor ?? "#FF9F0A",
		origin: "declarative",
		defaultEnabled: true,
		declarativeSpec: spec,
		defaultDirs: () => [spec.root_dir],
		detect: async ({ customPaths }) => {
			const files = collectDeclarativeFiles(spec, customPaths);
			return {
				detected: files.length > 0,
				session_files: files.length,
				paths: files.length > 0 ? [expandTilde(customPaths?.[0] || spec.root_dir)] : []
			};
		},
		pull: async (pCtx) => {
			const files = collectDeclarativeFiles(spec, pCtx.customPaths);
			for (const filePath of files) {
				if (pCtx.signal.aborted) {
					pCtx.report.cancelled = true;
					return;
				}
				const ckey = cursorKey(providerId, filePath);
				const loaded = await loadCursorIfFresh(pCtx.sourceCtx, ckey, filePath, pCtx.cutoffMs);
				if (loaded.skip) continue;
				try {
					let records = [];
					let cur = loaded.prev ? { ...loaded.prev } : emptyCursor(filePath, fileStem(filePath));
					cur.path = filePath;
					cur.last_sync_at = nowShanghaiRfc3339();
					let rootProject = null;
					let rootSessionId = null;
					if (spec.format === "jsonl") {
						const read = readIncrementalLines(filePath, loaded.prev);
						if (read.unchanged) continue;
						if (read.reset) cur = emptyCursor(filePath, fileStem(filePath));
						cur.byte_offset = read.newOffset;
						cur.size = read.size;
						cur.mtime_ms = read.mtimeMs;
						for (const line of read.lines) try {
							records.push(JSON.parse(line));
						} catch {
							continue;
						}
					} else {
						const st = statSync(filePath);
						const size = st.size;
						const mtimeMs = Math.trunc(st.mtimeMs);
						if (loaded.prev && size === loaded.prev.size && mtimeMs === loaded.prev.mtime_ms) continue;
						const parsed = JSON.parse(readFileSync(filePath, "utf8"));
						if (!Array.isArray(parsed) && parsed && typeof parsed === "object") {
							const rp = getByDotPath(parsed, spec.project_path);
							if (typeof rp === "string" && rp.trim()) rootProject = rp.trim();
							const rs = getByDotPath(parsed, spec.session_id_path);
							if (typeof rs === "string" && rs.trim()) rootSessionId = rs.trim();
						}
						const arr = Array.isArray(parsed) ? parsed : spec.messages_path ? getByDotPath(parsed, spec.messages_path) : [];
						const list = Array.isArray(arr) ? arr : [];
						const startIdx = loaded.prev && size >= loaded.prev.size && loaded.prev.byte_offset <= list.length ? loaded.prev.byte_offset : 0;
						records = list.slice(startIdx);
						cur.byte_offset = list.length;
						cur.size = size;
						cur.mtime_ms = mtimeMs;
					}
					if (rootSessionId) cur.session_id = rootSessionId;
					if (rootProject) cur.cwd = rootProject;
					pCtx.report.files_scanned = (pCtx.report.files_scanned ?? 0) + 1;
					pCtx.report.conversations++;
					if (records.length === 0) {
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						continue;
					}
					const out = [];
					let selfSess = false;
					for (let i = 0; i < records.length; i++) {
						const rec = records[i];
						const sidVal = getByDotPath(rec, spec.session_id_path);
						if (typeof sidVal === "string" && sidVal.trim()) cur.session_id = sidVal.trim();
						const projVal = getByDotPath(rec, spec.project_path);
						if (typeof projVal === "string" && projVal.trim()) cur.cwd = projVal.trim();
						if (cur.cwd && isExcludedPath(cur.cwd, pCtx.mirroRoot, pCtx.config.exclude_paths, pCtx.dshHome)) {
							selfSess = true;
							break;
						}
						const role = mapRole(getByDotPath(rec, spec.role_path), spec);
						if (!role) continue;
						const rawText = extractTextValue(getByDotPath(rec, spec.content_path));
						if (!rawText) continue;
						if (role === "user" && isMirroPrompt(rawText)) {
							selfSess = true;
							break;
						}
						const timeRaw = getByDotPath(rec, spec.time_path);
						const ts = normalizeTimestamp(typeof timeRaw === "string" || typeof timeRaw === "number" ? timeRaw : null);
						const ch = projectChannel(providerId, cur.cwd);
						const tags = ["#Agent会话", pCtx.categoryTagFor(ch)];
						const body = truncateText(redactAndCount(rawText, pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
						if (role === "user") cur.has_user_input = true;
						out.push(makeEvent(providerId, cur.session_id || fileStem(filePath), `d${i}-${cur.byte_offset}`, ch, role === "user" ? "user" : providerId, body, tags, ts, role, cur));
					}
					if (selfSess) {
						pCtx.report.self_skipped++;
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						continue;
					}
					await ingestCandidates(pCtx.sourceCtx, out, pCtx.report);
					await saveCursor(pCtx.sourceCtx, ckey, cur);
					pCtx.onProgress({
						conversation: projectChannel(providerId, cur.cwd),
						message: `已扫描 ${spec.title}（${pCtx.report.files_scanned ?? 0} 个文件）`,
						inserted: pCtx.report.inserted,
						skipped: pCtx.report.skipped
					});
				} catch (err) {
					pCtx.report.errors.push(`${providerId} ${pathBasename(filePath)}: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
		}
	};
}
// src/index.ts
const name = "mirro-source-agent-session";
const inject = ["mirro"];
const VALID_DEPTHS = /* @__PURE__ */ new Set([
	"dialogue_only",
	"with_tool_summary",
	"with_error_excerpt"
]);
function locateUiDir() {
	const here = dirname(fileURLToPath(import.meta.url));
	return resolve(here, "..", "ui");
}
function getDshHome() {
	return process.env.DSH_HOME?.trim() || join(homedir(), ".mirro", "dsh");
}
function resolveConfig(rec, registry) {
	const legacy = rec.agent_session && typeof rec.agent_session === "object" ? rec.agent_session : {};
	const pc = rec.plugin_config && typeof rec.plugin_config === "object" ? rec.plugin_config : {};
	const depthRaw = typeof pc.depth === "string" ? pc.depth : typeof legacy.depth === "string" ? legacy.depth : "with_tool_summary";
	const depth = VALID_DEPTHS.has(depthRaw) ? depthRaw : "with_tool_summary";
	const redact_secrets = typeof pc.redact_secrets === "boolean" ? pc.redact_secrets : typeof legacy.redact_secrets === "boolean" ? legacy.redact_secrets : true;
	const include_subagents = typeof pc.include_subagents === "boolean" ? pc.include_subagents : typeof legacy.include_subagents === "boolean" ? legacy.include_subagents : false;
	const exclude_paths = Array.isArray(pc.exclude_paths) ? pc.exclude_paths.filter((x) => typeof x === "string") : Array.isArray(legacy.exclude_paths) ? legacy.exclude_paths.filter((x) => typeof x === "string") : [];
	const providers = {};
	const pcProv = pc.providers && typeof pc.providers === "object" ? pc.providers : {};
	for (const p of registry.list()) if (typeof pcProv[p.id] === "boolean") providers[p.id] = pcProv[p.id];
	else if (typeof legacy[p.id] === "boolean") providers[p.id] = legacy[p.id];
	else providers[p.id] = p.defaultEnabled !== false;
	for (const [k, v] of Object.entries(pcProv)) if (typeof v === "boolean" && !(k in providers)) providers[k] = v;
	const custom_paths = {};
	if (pc.custom_paths && typeof pc.custom_paths === "object") {
		for (const [k, v] of Object.entries(pc.custom_paths)) if (Array.isArray(v)) {
			const clean = v.filter((x) => typeof x === "string" && x.trim().length > 0).map((x) => x.trim());
			if (clean.length > 0) custom_paths[k] = clean;
		}
	}
	const provider_configs = {};
	if (pc.provider_configs && typeof pc.provider_configs === "object" && !Array.isArray(pc.provider_configs)) {
		for (const [k, v] of Object.entries(pc.provider_configs)) if (v && typeof v === "object" && !Array.isArray(v)) provider_configs[k] = v;
	}
	const declarative_providers = [];
	if (Array.isArray(pc.declarative_providers)) for (const item of pc.declarative_providers) try {
		declarative_providers.push(normalizeDeclarativeSpec(item));
	} catch {}
	return {
		depth,
		redact_secrets,
		include_subagents,
		exclude_paths,
		providers,
		custom_paths,
		provider_configs,
		declarative_providers
	};
}
function mergeCustomPaths(base, providerConfig) {
	const fromCfgRaw = providerConfig.custom_dirs;
	const fromCfg = Array.isArray(fromCfgRaw) ? fromCfgRaw.filter((x) => typeof x === "string") : typeof fromCfgRaw === "string" ? fromCfgRaw.split(/\r?\n|,/) : [];
	return [...new Set([...base ?? [], ...fromCfg].map((s) => s.trim()).filter(Boolean))];
}
async function detectProvider(p, includeSubagents, customPaths, providerConfig = {}) {
	if (p.detect) try {
		return await p.detect({
			includeSubagents,
			customPaths,
			providerConfig
		});
	} catch {
		return {
			detected: false,
			session_files: 0,
			paths: []
		};
	}
	if (p.discover) try {
		const items = await p.discover();
		return {
			detected: items.length > 0,
			session_files: items.length,
			paths: items.slice(0, 5)
		};
	} catch {
		return {
			detected: false,
			session_files: 0,
			paths: []
		};
	}
	return {
		detected: false,
		session_files: 0,
		paths: []
	};
}
async function pullLegacyProvider(p, pCtx) {
	if (!p.readIncremental) return;
	const ckey = `provider:${p.id}`;
	const prevRaw = await pCtx.sourceCtx.cursors.get(ckey) ?? void 0;
	const res = await p.readIncremental(prevRaw, pCtx.signal);
	const candidates = [];
	for (const t of res.turns) {
		const ch = projectChannel(p.id, t.project);
		const clean = sanitizeExternalEvent({
			external_id: `${p.id}:${t.external_id}`,
			source_type: SOURCE_TYPE,
			source_channel: ch,
			sender: t.role === "user" ? "user" : p.id,
			content_text: t.content_text,
			tags: ["#Agent会话", pCtx.categoryTagFor(ch)],
			occurred_at: t.occurred_at,
			metadata: JSON.stringify({
				provider: p.id,
				session_id: t.session_id,
				turn_kind: t.role,
				...t.title ? { title: t.title } : {},
				...t.metadata ?? {}
			}),
			canonical_channel: `${p.id}:${t.session_id}`,
			content_kind: "message",
			sub_group: p.id
		}, pCtx.mirroRoot, pCtx.config, pCtx.dshHome);
		if (!clean) {
			pCtx.report.self_skipped++;
			continue;
		}
		pCtx.report.redacted += clean.redacted;
		candidates.push(clean.event);
	}
	if (candidates.length > 0) {
		pCtx.report.files_scanned = (pCtx.report.files_scanned ?? 0) + 1;
		pCtx.report.conversations++;
		await ingestCandidates(pCtx.sourceCtx, candidates, pCtx.report);
		pCtx.onProgress({
			conversation: p.title,
			message: `已同步 ${p.title}（${candidates.length} 条）`,
			inserted: pCtx.report.inserted,
			skipped: pCtx.report.skipped
		});
	}
	if (res.nextCursor !== void 0) await pCtx.sourceCtx.cursors.set(ckey, res.nextCursor);
}
function createAgentSessionHub(registry, uiDir = locateUiDir()) {
	let detectCache = null;
	const lastErrors = /* @__PURE__ */ new Map();
	const declDisposers = /* @__PURE__ */ new Map();
	function syncDeclarativeProviders(specs = []) {
		const wanted = /* @__PURE__ */ new Map();
		for (const s of specs) wanted.set(s.id, s);
		for (const [id, entry] of declDisposers.entries()) if (!wanted.has(id)) {
			entry.dispose();
			declDisposers.delete(id);
		}
		for (const [id, spec] of wanted.entries()) {
			const sig = JSON.stringify(spec);
			const prev = declDisposers.get(id);
			if (prev && prev.sig === sig) continue;
			if (prev) {
				prev.dispose();
				declDisposers.delete(id);
			}
			const existing = registry.get(id);
			if (existing && existing.origin !== "declarative") continue;
			const dispose = registry.register(createDeclarativeProvider(spec));
			declDisposers.set(id, {
				sig,
				dispose
			});
		}
	}
	async function persistPluginConfig(ctx, next) {
		await ctx.config.savePluginConfig(next);
		detectCache = null;
	}
	async function buildStatus(ctx, force = false) {
		const rec = await ctx.config.get();
		syncDeclarativeProviders(resolveConfig(rec, registry).declarative_providers);
		const finalCfg = resolveConfig(rec, registry);
		const providers = registry.list();
		const cacheKey = JSON.stringify({
			sub: finalCfg.include_subagents,
			cp: finalCfg.custom_paths,
			pc: finalCfg.provider_configs,
			ids: providers.map((p) => `${p.id}:${p.version ?? ""}`)
		});
		let detMap = !force && detectCache?.key === cacheKey ? detectCache.map : null;
		if (!detMap) {
			detMap = /* @__PURE__ */ new Map();
			for (const p of providers) {
				const pCfg = finalCfg.provider_configs?.[p.id] ?? {};
				const mergedPaths = mergeCustomPaths(finalCfg.custom_paths?.[p.id], pCfg);
				detMap.set(p.id, await detectProvider(p, finalCfg.include_subagents, mergedPaths, pCfg));
			}
			detectCache = {
				key: cacheKey,
				map: detMap
			};
		}
		const [totalEvents, cursors, convSummaries, maintenance] = await Promise.all([
			ctx.bridge.countEventsBySource(SOURCE_TYPE).catch(() => 0),
			ctx.cursors.list().catch(() => ({})),
			ctx.bridge.listConversations(SOURCE_TYPE).catch(() => []),
			ctx.bridge.maintenanceStatus().catch(() => null)
		]);
		let lastSyncAt = null;
		for (const raw of Object.values(cursors)) {
			const c = parseCursor(raw);
			if (c?.last_sync_at && (!lastSyncAt || c.last_sync_at > lastSyncAt)) lastSyncAt = c.last_sync_at;
		}
		const providerStatuses = providers.map((p) => {
			const det = detMap.get(p.id) ?? {
				detected: false,
				session_files: 0,
				paths: []
			};
			const pCfg = finalCfg.provider_configs?.[p.id] ?? {};
			const ui = p.origin === "declarative" || p.declarativeSpec ? { mode: "declarative" } : p.ui?.mode === "custom" ? {
				mode: "custom",
				url: `/mirro/plugin-ui/agent_session:${encodeURIComponent(p.id)}/`
			} : { mode: "schema" };
			return {
				id: p.id,
				pkg: p.pkg,
				version: p.version ?? "0.1.0",
				title: p.title,
				description: p.description ?? "",
				badge: p.badge ?? p.title.slice(0, 1).toUpperCase(),
				accentColor: p.accentColor ?? "#AF52DE",
				origin: p.origin ?? (p.builtin ? "official" : "community"),
				builtin: Boolean(p.builtin),
				enabled: finalCfg.providers[p.id] !== false,
				detected: det.detected,
				session_files: det.session_files,
				paths: det.paths,
				default_dirs: p.defaultDirs?.() ?? [],
				custom_paths: finalCfg.custom_paths?.[p.id] ?? [],
				ui,
				configSchema: p.configSchema ?? [],
				actions: p.actions ?? [],
				providerConfig: pCfg,
				declarativeSpec: p.declarativeSpec,
				lastError: lastErrors.get(p.id) ?? null
			};
		});
		const anyDetected = providerStatuses.some((p) => p.detected);
		return {
			source: SOURCE_TYPE,
			id: "agent_session/hub",
			title: "本地 Agent 会话",
			readiness: { state: providerStatuses.length === 0 ? "tool_missing" : anyDetected ? "ready" : "tool_missing" },
			version: "0.2.0",
			conversations: convSummaries.map((s) => ({
				kind: "project",
				key: s.channel,
				title: s.channel,
				enabled: true,
				cursor: s.last_occurred_at
			})),
			extra: {
				config: finalCfg,
				providers: providerStatuses,
				total_events: totalEvents,
				last_sync_at: lastSyncAt,
				maintenance
			}
		};
	}
	async function runPull(ctx, params, signal, onProgress, onlyProviderId) {
		const rec = await ctx.config.get();
		syncDeclarativeProviders(resolveConfig(rec, registry).declarative_providers);
		const cfg = resolveConfig(rec, registry);
		const categories = (await ctx.bridge.getSettings().catch(() => null))?.categories ?? {};
		const categoryTagFor = (channel) => {
			const cat = categories[`${SOURCE_TYPE}:${channel}`]?.trim();
			return cat ? `#${cat.replace(/^#+/, "")}` : "#工作";
		};
		const windowDays = params?.all ? null : typeof params?.first_window_days === "number" || params?.first_window_days === null ? params.first_window_days : typeof params?.days === "number" ? params.days : 7;
		const cutoffMs = windowDays !== null && windowDays > 0 ? Date.now() - Math.max(1, windowDays) * 864e5 : null;
		const report = {
			conversations: 0,
			inserted: 0,
			updated: 0,
			skipped: 0,
			media_saved: 0,
			media_failed: 0,
			redacted: 0,
			self_skipped: 0,
			files_scanned: 0,
			errors: []
		};
		const targets = registry.list().filter((p) => {
			if (onlyProviderId) return p.id === onlyProviderId;
			if (cfg.providers[p.id] === false) return false;
			if (params?.conversations && params.conversations.length > 0) return params.conversations.some((c) => c === p.id || c.startsWith(`${p.id} ·`) || c.startsWith(`${p.id}:`));
			return true;
		});
		const dshHome = getDshHome();
		for (const p of targets) {
			if (signal.aborted) {
				report.cancelled = true;
				break;
			}
			const pCfg = cfg.provider_configs?.[p.id] ?? {};
			const customPaths = mergeCustomPaths(cfg.custom_paths?.[p.id], pCfg);
			const pCtx = {
				mirroRoot: ctx.root,
				dshHome,
				config: cfg,
				customPaths,
				providerConfig: pCfg,
				cutoffMs,
				signal,
				report,
				sourceCtx: ctx,
				categoryTagFor,
				onProgress
			};
			try {
				lastErrors.delete(p.id);
				if (p.pull) await p.pull(pCtx);
				else if (p.readIncremental) await pullLegacyProvider(p, pCtx);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				lastErrors.set(p.id, msg);
				report.errors.push(`${p.id}: ${msg}`);
			}
		}
		detectCache = null;
		return report;
	}
	async function saveProviderConfigPatch(ctx, providerId, patch, secrets) {
		const cur = resolveConfig(await ctx.config.get(), registry);
		const nextProvCfgs = { ...cur.provider_configs ?? {} };
		nextProvCfgs[providerId] = {
			...nextProvCfgs[providerId] ?? {},
			...patch
		};
		await persistPluginConfig(ctx, {
			...cur,
			provider_configs: nextProvCfgs
		});
		if (secrets && typeof secrets === "object") {
			for (const [k, v] of Object.entries(secrets)) if (typeof v === "string" && v.trim()) await ctx.secrets.set(`${providerId}_${k}`, v.trim());
		}
	}
	async function routeProviderRpc(ctx, params, allowWrite) {
		const providerId = typeof params.providerId === "string" ? params.providerId.trim() : "";
		const method = typeof params.method === "string" ? params.method.trim() : "";
		const rpcParams = params.params && typeof params.params === "object" ? params.params : {};
		if (!providerId || !method) throw new Error("Missing providerId or method");
		const prov = registry.get(providerId);
		if (!prov) throw new Error(`Unknown agent provider: ${providerId}`);
		const fn = prov.rpc?.[method];
		if (!fn) throw new Error(`Unknown RPC "${method}" on provider "${providerId}"`);
		const res = await fn(ctx, rpcParams, resolveConfig(await ctx.config.get(), registry).provider_configs?.[providerId] ?? {});
		if (allowWrite && res && typeof res === "object" && "__saveConfig" in res) {
			const savePatch = res.__saveConfig;
			if (savePatch && typeof savePatch === "object" && !Array.isArray(savePatch)) await saveProviderConfigPatch(ctx, providerId, savePatch);
		}
		return res;
	}
	return {
		plugin: {
			id: SOURCE_TYPE,
			pkg: "@mirro/source-agent-session",
			version: "0.2.0",
			title: "本地 Agent 会话",
			description: "薄 Hub 容器：零内置采集器，统一托管脱敏、防自引用、游标与降噪管道，支持热插拔二级 Agent 子插件与声明式 JSONL 适配器。",
			badge: "AI",
			accentColor: "#AF52DE",
			category: "agent",
			defaultTag: "#Agent会话",
			capabilities: ["pull", "time_range"],
			ui: {
				mode: "custom",
				uiDir,
				entry: "index.html"
			},
			status: (ctx, opts) => buildStatus(ctx, opts?.force ?? false),
			pull: async (ctx, params, signalOrHooks) => {
				const isHooks = Boolean(signalOrHooks && "onProgress" in signalOrHooks);
				return runPull(ctx, params, isHooks ? signalOrHooks.signal : signalOrHooks ?? new AbortController().signal, isHooks ? signalOrHooks.onProgress : () => {});
			},
			rpc: {
				redetect: async (ctx) => {
					detectCache = null;
					return buildStatus(ctx, true);
				},
				saveConfig: async (ctx, params) => {
					const cur = resolveConfig(await ctx.config.get(), registry);
					await persistPluginConfig(ctx, {
						...cur,
						depth: typeof params.depth === "string" && VALID_DEPTHS.has(params.depth) ? params.depth : cur.depth,
						redact_secrets: typeof params.redact_secrets === "boolean" ? params.redact_secrets : cur.redact_secrets,
						include_subagents: typeof params.include_subagents === "boolean" ? params.include_subagents : cur.include_subagents,
						exclude_paths: Array.isArray(params.exclude_paths) ? params.exclude_paths.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean) : cur.exclude_paths,
						providers: params.providers && typeof params.providers === "object" ? {
							...cur.providers,
							...params.providers
						} : cur.providers,
						custom_paths: params.custom_paths && typeof params.custom_paths === "object" ? {
							...cur.custom_paths ?? {},
							...params.custom_paths
						} : cur.custom_paths
					});
					return buildStatus(ctx, true);
				},
				saveProviderConfig: async (ctx, params) => {
					const providerId = typeof params.providerId === "string" ? params.providerId.trim() : "";
					if (!providerId) throw new Error("Missing providerId");
					await saveProviderConfigPatch(ctx, providerId, params.config && typeof params.config === "object" ? params.config : {}, params.secrets && typeof params.secrets === "object" ? params.secrets : void 0);
					return buildStatus(ctx, true);
				},
				invokeProviderAction: async (ctx, params) => {
					const providerId = typeof params.providerId === "string" ? params.providerId.trim() : "";
					const actionId = typeof params.actionId === "string" ? params.actionId.trim() : "";
					if (!providerId || !actionId) throw new Error("Missing providerId or actionId");
					if (actionId === "reset_cursor") {
						const cursors = await ctx.cursors.list();
						let deleted = 0;
						for (const key of Object.keys(cursors)) if (key.startsWith(`${providerId}:`) || key === `provider:${providerId}`) {
							await ctx.cursors.delete(key);
							deleted++;
						}
						lastErrors.delete(providerId);
						return {
							message: `已重置 ${providerId} 的 ${deleted} 条游标`,
							deleted,
							refreshStatus: true
						};
					}
					const prov = registry.get(providerId);
					if (!prov) throw new Error(`Unknown agent provider: ${providerId}`);
					if (!prov.invokeAction) throw new Error(`Provider "${providerId}" does not support actions`);
					const cur = resolveConfig(await ctx.config.get(), registry);
					return prov.invokeAction(ctx, actionId, params.payload, cur.provider_configs?.[providerId] ?? {});
				},
				providerReadRpc: async (ctx, params) => routeProviderRpc(ctx, params, false),
				providerWriteRpc: async (ctx, params) => routeProviderRpc(ctx, params, true),
				previewDeclarativeProvider: async (ctx, params) => {
					const spec = normalizeDeclarativeSpec(params.spec);
					const cur = resolveConfig(await ctx.config.get(), registry);
					return previewDeclarativeSpec(spec, typeof params.sampleText === "string" ? params.sampleText : void 0, cur.redact_secrets);
				},
				saveDeclarativeProvider: async (ctx, params) => {
					const spec = normalizeDeclarativeSpec(params.spec);
					const existing = registry.get(spec.id);
					if (existing && existing.origin !== "declarative") throw new Error(`Provider ID "${spec.id}" 已被代码子插件占用，请换一个 ID`);
					const cur = resolveConfig(await ctx.config.get(), registry);
					const list = (cur.declarative_providers ?? []).filter((x) => x.id !== spec.id);
					list.push(spec);
					await persistPluginConfig(ctx, {
						...cur,
						providers: {
							...cur.providers,
							[spec.id]: true
						},
						declarative_providers: list
					});
					syncDeclarativeProviders(list);
					return buildStatus(ctx, true);
				},
				deleteDeclarativeProvider: async (ctx, params) => {
					const providerId = typeof params.providerId === "string" ? params.providerId.trim() : "";
					if (!providerId) throw new Error("Missing providerId");
					const cur = resolveConfig(await ctx.config.get(), registry);
					const list = (cur.declarative_providers ?? []).filter((x) => x.id !== providerId);
					await persistPluginConfig(ctx, {
						...cur,
						declarative_providers: list
					});
					syncDeclarativeProviders(list);
					return buildStatus(ctx, true);
				},
				pullProvider: async (ctx, params, hooks) => {
					const providerId = typeof params.providerId === "string" ? params.providerId.trim() : "";
					if (!providerId) throw new Error("Missing providerId");
					return runPull(ctx, { first_window_days: typeof params.days === "number" ? params.days : 7 }, hooks.signal, hooks.onProgress, providerId);
				},
				getMaintenance: async (ctx) => ctx.bridge.maintenanceStatus(),
				saveMaintenance: async (ctx, params) => {
					const s = params.settings;
					if (!s || typeof s !== "object") throw new Error("Missing maintenance settings");
					return ctx.bridge.maintenanceSave(s);
				},
				runMaintenance: async (ctx) => ctx.bridge.maintenanceRun()
			}
		},
		dispose: () => {
			for (const entry of declDisposers.values()) entry.dispose();
			declDisposers.clear();
		}
	};
}
function createAgentSessionPlugin(registry, uiDir = locateUiDir()) {
	return createAgentSessionHub(registry, uiDir).plugin;
}
function apply(ctx) {
	const hub = createAgentSessionHub(ctx.mirro.agentSessions);
	ctx.effect(() => {
		const disposeSrc = ctx.mirro.sources.register(hub.plugin);
		return () => {
			hub.dispose();
			disposeSrc();
		};
	}, "mirro-source-agent-session");
}
export { MAX_EVENT_CHARS, MAX_TOOL_SUMMARY_CHARS, NamedRegistry, SOURCE_TYPE, apply, buildMeta, canonicalizePath, collectDeclarativeFiles, createAgentSessionHub, createAgentSessionPlugin, createAgentSessionRegistry, createDeclarativeProvider, createPromptRegistry, createSourceRegistry, cursorKey, emptyCursor, expandTilde, extractTextValue, fileStem, flushTools, formatToolSummary, getByDotPath, ingestCandidates, inject, isExcludedPath, isMirroPrompt, isUnderPath, loadCursorIfFresh, makeEvent, name, normalizeDeclarativeSpec, normalizeTimestamp, nowShanghaiRfc3339, parseCursor, pathBasename, previewDeclarativeSpec, probePathsExist, projectChannel, readIncrementalLines, redactAndCount, redactSecrets, resolveConfig, sanitizeExternalEvent, saveCursor, truncateInline, truncateText };
