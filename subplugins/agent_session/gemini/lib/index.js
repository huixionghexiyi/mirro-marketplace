import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { createHash } from "node:crypto";
// ../sdk/lib/index.js
/** Shared ingestion pipeline for local coding-agent session providers. */
const SOURCE_TYPE = "agent_session";
const MAX_EVENT_CHARS = 4e3;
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
const name = "mirro-agent-provider-gemini";
const inject = ["mirro"];
const PROVIDER = "gemini";
function defaultGeminiTmpDir() {
	return join(homedir(), ".gemini", "tmp");
}
function parseDirList(customPaths, providerConfig) {
	const fromCfgRaw = providerConfig?.custom_dirs;
	const fromCfg = Array.isArray(fromCfgRaw) ? fromCfgRaw.filter((x) => typeof x === "string") : typeof fromCfgRaw === "string" ? fromCfgRaw.split(/\r?\n|,/) : [];
	const merged = [...customPaths ?? [], ...fromCfg].map((s) => s.trim()).filter(Boolean);
	const list = merged.length > 0 ? merged.map(expandTilde) : [defaultGeminiTmpDir()];
	return [...new Set(list.filter((d) => d && existsSync(d)))];
}
function collectGeminiFiles(root) {
	const out = [];
	let entries;
	try {
		entries = readdirSync(root);
	} catch {
		return out;
	}
	for (const name of entries) {
		const chatsDir = join(root, name, "chats");
		if (!existsSync(chatsDir)) continue;
		try {
			for (const f of readdirSync(chatsDir)) if (f.startsWith("session-") && f.endsWith(".json")) out.push(join(chatsDir, f));
		} catch {
			continue;
		}
	}
	if (out.length === 0) {
		for (const f of entries) if (f.startsWith("session-") && f.endsWith(".json")) out.push(join(root, f));
	}
	out.sort();
	return out;
}
function extractGeminiText(content) {
	if (typeof content === "string") return content.trim();
	if (Array.isArray(content)) return content.map((p) => {
		if (typeof p === "string") return p.trim();
		if (p && typeof p === "object" && typeof p.text === "string") return p.text.trim();
		return "";
	}).filter(Boolean).join("\n");
	return "";
}
function createGeminiProvider() {
	return {
		id: PROVIDER,
		pkg: "@mirro/agent-provider-gemini",
		version: "0.1.0",
		title: "Gemini CLI",
		description: "增量读取 ~/.gemini/tmp/<proj>/chats/session-*.json 对话与工具调用。",
		badge: "G",
		accentColor: "#00A3A3",
		origin: "official",
		defaultEnabled: true,
		ui: { mode: "schema" },
		configSchema: [{
			key: "custom_dirs",
			label: "自定义 Gemini tmp 目录（每行一个，留空使用 ~/.gemini/tmp）",
			type: "textarea",
			placeholder: "~/.gemini/tmp",
			default: ""
		}],
		defaultDirs: () => [defaultGeminiTmpDir()],
		detect: async ({ customPaths, providerConfig }) => {
			const dirs = parseDirList(customPaths, providerConfig);
			if (dirs.length === 0) return {
				detected: false,
				session_files: 0,
				paths: []
			};
			let count = 0;
			for (const d of dirs) count += collectGeminiFiles(d).length;
			return {
				detected: true,
				session_files: count,
				paths: dirs
			};
		},
		pull: async (pCtx) => {
			const dirs = parseDirList(pCtx.customPaths, pCtx.providerConfig);
			for (const dir of dirs) for (const filePath of collectGeminiFiles(dir)) {
				if (pCtx.signal.aborted) {
					pCtx.report.cancelled = true;
					return;
				}
				const ckey = cursorKey(PROVIDER, filePath);
				const loaded = await loadCursorIfFresh(pCtx.sourceCtx, ckey, filePath, pCtx.cutoffMs);
				if (loaded.skip) continue;
				try {
					const st = statSync(filePath);
					const size = st.size;
					const mtimeMs = Math.trunc(st.mtimeMs);
					const prev = loaded.prev;
					if (prev && size === prev.size && mtimeMs === prev.mtime_ms) continue;
					const parsed = JSON.parse(readFileSync(filePath, "utf8"));
					const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
					const startIdx = prev && size >= prev.size && prev.byte_offset <= messages.length ? prev.byte_offset : 0;
					pCtx.report.files_scanned = (pCtx.report.files_scanned ?? 0) + 1;
					pCtx.report.conversations++;
					const sessionId = typeof parsed.sessionId === "string" && parsed.sessionId ? parsed.sessionId : fileStem(filePath);
					const projLabel = typeof parsed.projectHash === "string" && parsed.projectHash.slice(0, 10) || basename(dirname(dirname(filePath))) || "未分类";
					const cur = prev && startIdx > 0 ? { ...prev } : emptyCursor(filePath, sessionId);
					cur.path = filePath;
					cur.session_id = sessionId;
					cur.size = size;
					cur.mtime_ms = mtimeMs;
					cur.byte_offset = messages.length;
					cur.last_sync_at = nowShanghaiRfc3339();
					const slice = messages.slice(startIdx);
					if (slice.length === 0) {
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						continue;
					}
					const ch = projectChannel(PROVIDER, projLabel);
					const tags = ["#Agent会话", pCtx.categoryTagFor(ch)];
					const out = [];
					let selfSess = false;
					for (let i = 0; i < slice.length; i++) {
						const rawMsg = slice[i];
						if (!rawMsg || typeof rawMsg !== "object") continue;
						const m = rawMsg;
						if ((typeof m.type === "string" ? m.type : typeof m.role === "string" ? m.role : "") === "user" && isMirroPrompt(extractGeminiText(m.content))) {
							selfSess = true;
							break;
						}
					}
					if (selfSess) {
						pCtx.report.self_skipped++;
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						continue;
					}
					for (let i = 0; i < slice.length; i++) {
						const rawMsg = slice[i];
						if (!rawMsg || typeof rawMsg !== "object") continue;
						const m = rawMsg;
						const roleRaw = String(m.type ?? m.role ?? "").toLowerCase();
						const ts = normalizeTimestamp(typeof m.timestamp === "string" ? m.timestamp : null);
						const suffix = typeof m.id === "string" && m.id ? m.id : `m${startIdx + i}`;
						const isUser = roleRaw === "user";
						const isAssistant = roleRaw === "gemini" || roleRaw === "assistant" || roleRaw === "model";
						if (!isUser && !isAssistant) continue;
						const text = extractGeminiText(m.content);
						const model = typeof m.model === "string" ? m.model : null;
						const toolCalls = Array.isArray(m.toolCalls) ? m.toolCalls : Array.isArray(m.tool_calls) ? m.tool_calls : [];
						const tools = [];
						if (pCtx.config.depth !== "dialogue_only") for (const tc of toolCalls) {
							if (!tc || typeof tc !== "object") continue;
							const tObj = tc;
							const tName = typeof tObj.name === "string" ? tObj.name : "tool";
							tools.push(tName);
							const tErr = tObj.error ?? (tObj.status === "error" ? tObj.result : null);
							if (typeof tErr === "string" && tErr.trim()) {
								const limit = pCtx.config.depth === "with_error_excerpt" ? 500 : 180;
								const short = truncateInline(redactAndCount(tErr, pCtx.config.redact_secrets, pCtx.report), limit);
								if (short) {
									flushTools(PROVIDER, cur, ch, tags, out);
									out.push(makeEvent(PROVIDER, sessionId, `${suffix}:err`, ch, "tool", `[工具错误] ${short}`, tags, ts, "error", cur));
								}
							}
						}
						if (text) {
							if (isUser && isMirroPrompt(text)) {
								pCtx.report.self_skipped++;
								continue;
							}
							flushTools(PROVIDER, cur, ch, tags, out);
							let body = truncateText(redactAndCount(text, pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
							if (tools.length > 0) body += `\n\n${formatToolSummary(tools)}`;
							if (isUser) cur.has_user_input = true;
							out.push(makeEvent(PROVIDER, sessionId, suffix, ch, isUser ? "user" : PROVIDER, body, tags, ts, isUser ? "user" : "assistant", cur, isAssistant ? model : null));
						} else if (tools.length > 0) {
							if (!cur.pending_anchor) {
								cur.pending_anchor = suffix;
								cur.pending_ts = ts;
							}
							cur.pending_tools.push(...tools);
						}
					}
					flushTools(PROVIDER, cur, ch, tags, out);
					await ingestCandidates(pCtx.sourceCtx, out, pCtx.report);
					await saveCursor(pCtx.sourceCtx, ckey, cur);
					pCtx.onProgress({
						conversation: ch,
						message: `已扫描 Gemini CLI 会话（${pCtx.report.files_scanned ?? 0} 个文件）`,
						inserted: pCtx.report.inserted,
						skipped: pCtx.report.skipped
					});
				} catch (err) {
					pCtx.report.errors.push(`gemini ${pathBasename(filePath)}: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
		}
	};
}
function apply(ctx) {
	ctx.effect(() => ctx.mirro.agentSessions.register(createGeminiProvider()), "mirro-agent-provider:gemini");
}
export { PROVIDER, apply, collectGeminiFiles, createGeminiProvider, defaultGeminiTmpDir, inject, name };
