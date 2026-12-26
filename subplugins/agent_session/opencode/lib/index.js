import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, normalize, resolve } from "node:path";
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
const name = "mirro-agent-provider-opencode";
const inject = ["mirro"];
const PROVIDER = "opencode";
function defaultOpencodeDirs() {
	const list = [];
	const xdg = process.env.XDG_DATA_HOME?.trim();
	if (xdg) list.push(join(xdg, "opencode", "storage"));
	list.push(join(homedir(), ".local", "share", "opencode", "storage"));
	return [...new Set(list)];
}
function parseDirList(customPaths, providerConfig) {
	const raw = providerConfig?.custom_dirs;
	const fromCfg = Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : typeof raw === "string" ? raw.split(/\r?\n|,/) : [];
	const merged = [...customPaths ?? [], ...fromCfg].map((s) => s.trim()).filter(Boolean);
	const list = merged.length > 0 ? merged.map(expandTilde) : defaultOpencodeDirs();
	return [...new Set(list.filter((d) => d && existsSync(d)))];
}
function collectSessionFiles(storageRoot) {
	const sessDir = join(storageRoot, "session");
	if (!existsSync(sessDir)) return [];
	const out = [];
	const walk = (dir) => {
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
			if (st.isDirectory()) walk(full);
			else if (entry.endsWith(".json")) out.push(full);
		}
	};
	walk(sessDir);
	out.sort();
	return out;
}
function readJsonSafe(filePath) {
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
	} catch {
		return null;
	}
}
function listJsonFilesSorted(dir) {
	if (!existsSync(dir)) return [];
	let entries;
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	const items = [];
	for (const f of entries) {
		if (!f.endsWith(".json")) continue;
		const full = join(dir, f);
		const data = readJsonSafe(full);
		if (!data) continue;
		const timeObj = data.time && typeof data.time === "object" ? data.time : null;
		const created = typeof timeObj?.created === "number" ? timeObj.created : 0;
		items.push({
			path: full,
			data,
			created
		});
	}
	items.sort((a, b) => a.created !== b.created ? a.created - b.created : a.path.localeCompare(b.path));
	return items;
}
function createOpencodeProvider() {
	return {
		id: PROVIDER,
		pkg: "@mirro/agent-provider-opencode",
		version: "0.1.0",
		title: "OpenCode",
		description: "读取 ~/.local/share/opencode/storage 结构化会话、消息与 tool parts。",
		badge: "O",
		accentColor: "#5856D6",
		origin: "official",
		defaultEnabled: true,
		ui: { mode: "schema" },
		configSchema: [{
			key: "custom_dirs",
			label: "自定义 OpenCode Storage 目录（每行一个，留空使用 ~/.local/share/opencode/storage）",
			type: "textarea",
			placeholder: "~/.local/share/opencode/storage",
			default: ""
		}, {
			key: "include_tool_parts",
			label: "包含工具调用 part 摘要",
			type: "boolean",
			default: true
		}],
		defaultDirs: () => defaultOpencodeDirs(),
		detect: async ({ customPaths, providerConfig }) => {
			const dirs = parseDirList(customPaths, providerConfig);
			if (dirs.length === 0) return {
				detected: false,
				session_files: 0,
				paths: []
			};
			let count = 0;
			for (const d of dirs) count += collectSessionFiles(d).length;
			return {
				detected: true,
				session_files: count,
				paths: dirs
			};
		},
		pull: async (pCtx) => {
			const dirs = parseDirList(pCtx.customPaths, pCtx.providerConfig);
			const includeToolParts = pCtx.providerConfig?.include_tool_parts !== false;
			for (const storageRoot of dirs) for (const sessFile of collectSessionFiles(storageRoot)) {
				if (pCtx.signal.aborted) {
					pCtx.report.cancelled = true;
					return;
				}
				const ckey = cursorKey(PROVIDER, sessFile);
				const loaded = await loadCursorIfFresh(pCtx.sourceCtx, ckey, sessFile, pCtx.cutoffMs);
				if (loaded.skip) continue;
				try {
					const sess = readJsonSafe(sessFile);
					if (!sess) continue;
					const sessionId = typeof sess.id === "string" && sess.id ? sess.id : fileStem(sessFile);
					const msgDir = join(storageRoot, "message", sessionId);
					const msgs = listJsonFilesSorted(msgDir);
					const st = statSync(sessFile);
					const msgDirMtime = existsSync(msgDir) ? Math.trunc(statSync(msgDir).mtimeMs) : 0;
					const combinedMtime = Math.max(Math.trunc(st.mtimeMs), msgDirMtime);
					const prev = loaded.prev;
					if (prev && msgs.length === prev.byte_offset && combinedMtime === prev.mtime_ms) continue;
					const cwd = typeof sess.directory === "string" && sess.directory || typeof sess.cwd === "string" && sess.cwd || null;
					if (cwd && isExcludedPath(cwd, pCtx.mirroRoot, pCtx.config.exclude_paths, pCtx.dshHome)) {
						pCtx.report.self_skipped++;
						const skipCur = emptyCursor(sessFile, sessionId);
						skipCur.byte_offset = msgs.length;
						skipCur.mtime_ms = combinedMtime;
						skipCur.size = st.size;
						skipCur.cwd = cwd;
						skipCur.last_sync_at = nowShanghaiRfc3339();
						await saveCursor(pCtx.sourceCtx, ckey, skipCur);
						continue;
					}
					const startIdx = prev && msgs.length >= prev.byte_offset ? prev.byte_offset : 0;
					const slice = msgs.slice(startIdx);
					pCtx.report.files_scanned = (pCtx.report.files_scanned ?? 0) + 1;
					pCtx.report.conversations++;
					const cur = prev && startIdx > 0 ? { ...prev } : emptyCursor(sessFile, sessionId);
					cur.path = sessFile;
					cur.session_id = sessionId;
					cur.cwd = cwd;
					cur.ai_title = typeof sess.title === "string" && sess.title.trim() ? sess.title.trim() : cur.ai_title;
					cur.byte_offset = msgs.length;
					cur.size = st.size;
					cur.mtime_ms = combinedMtime;
					cur.last_sync_at = nowShanghaiRfc3339();
					if (slice.length === 0) {
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						continue;
					}
					const ch = projectChannel(PROVIDER, cwd);
					const tags = ["#Agent会话", pCtx.categoryTagFor(ch)];
					const out = [];
					let selfSess = false;
					for (let i = 0; i < slice.length; i++) {
						const item = slice[i];
						const m = item.data;
						const msgId = typeof m.id === "string" && m.id ? m.id : fileStem(item.path);
						const role = typeof m.role === "string" ? m.role.toLowerCase() : "";
						if (role !== "user" && role !== "assistant") continue;
						const parts = listJsonFilesSorted(join(storageRoot, "part", msgId));
						const texts = [];
						const tools = [];
						for (const pItem of parts) {
							const p = pItem.data;
							const ptype = typeof p.type === "string" ? p.type : "";
							if (ptype === "text" && typeof p.text === "string" && p.text.trim()) texts.push(p.text.trim());
							else if (includeToolParts && pCtx.config.depth !== "dialogue_only" && (ptype === "tool" || ptype === "tool-invocation" || ptype === "tool_use")) {
								const tName = typeof p.tool === "string" && p.tool || typeof p.name === "string" && p.name || "tool";
								tools.push(tName);
							}
						}
						if (texts.length === 0 && typeof m.content === "string" && m.content.trim()) texts.push(m.content.trim());
						const timeObj = m.time && typeof m.time === "object" ? m.time : null;
						const ts = normalizeTimestamp(typeof timeObj?.created === "number" ? timeObj.created : typeof m.createdAt === "string" ? m.createdAt : null);
						const model = typeof m.modelID === "string" ? m.modelID : typeof m.model === "string" ? m.model : null;
						if (texts.length > 0) {
							const joined = texts.join("\n\n");
							if (role === "user" && isMirroPrompt(joined)) {
								selfSess = true;
								break;
							}
							flushTools(PROVIDER, cur, ch, tags, out);
							let body = truncateText(redactAndCount(joined, pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
							if (tools.length > 0) body += `\n\n${formatToolSummary(tools)}`;
							if (role === "user") cur.has_user_input = true;
							out.push(makeEvent(PROVIDER, sessionId, msgId, ch, role === "user" ? "user" : PROVIDER, body, tags, ts, role, cur, role === "assistant" ? model : null));
						} else if (tools.length > 0) {
							if (!cur.pending_anchor) {
								cur.pending_anchor = msgId;
								cur.pending_ts = ts;
							}
							cur.pending_tools.push(...tools);
						}
					}
					if (selfSess) {
						pCtx.report.self_skipped++;
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						continue;
					}
					flushTools(PROVIDER, cur, ch, tags, out);
					await ingestCandidates(pCtx.sourceCtx, out, pCtx.report);
					await saveCursor(pCtx.sourceCtx, ckey, cur);
					pCtx.onProgress({
						conversation: ch,
						message: `已扫描 OpenCode 会话（${pCtx.report.files_scanned ?? 0} 个文件）`,
						inserted: pCtx.report.inserted,
						skipped: pCtx.report.skipped
					});
				} catch (err) {
					pCtx.report.errors.push(`opencode ${pathBasename(sessFile)}: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
		}
	};
}
function apply(ctx) {
	ctx.effect(() => ctx.mirro.agentSessions.register(createOpencodeProvider()), "mirro-agent-provider:opencode");
}
export { PROVIDER, apply, createOpencodeProvider, defaultOpencodeDirs, inject, name };
