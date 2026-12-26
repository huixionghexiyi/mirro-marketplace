import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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
const name = "mirro-agent-provider-cursor";
const inject = ["mirro"];
const PROVIDER = "cursor";
function locateUiDir() {
	const here = dirname(fileURLToPath(import.meta.url));
	return resolve(here, "..", "ui");
}
function defaultCursorWorkspaceStorage() {
	if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "Cursor", "User", "workspaceStorage");
	if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Cursor", "User", "workspaceStorage");
	return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "Cursor", "User", "workspaceStorage");
}
function parseCustomDirs(customPaths, providerConfig) {
	const raw = providerConfig?.custom_dirs;
	const fromCfg = Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : typeof raw === "string" ? raw.split(/\r?\n|,/) : [];
	return [...new Set([...customPaths ?? [], ...fromCfg].map((s) => s.trim()).filter(Boolean).map(expandTilde))];
}
function resolveStorageRoots(customPaths, providerConfig) {
	const custom = parseCustomDirs(customPaths, providerConfig);
	const list = custom.length > 0 ? custom : [defaultCursorWorkspaceStorage()];
	return [...new Set(list.filter((d) => d && existsSync(d)))];
}
function decodeFileUri(uri) {
	const t = uri.trim();
	let rest = t;
	if (t.startsWith("file://localhost/")) rest = `/${t.slice(17)}`;
	else if (t.startsWith("file://")) rest = t.slice(7);
	try {
		rest = decodeURIComponent(rest);
	} catch {}
	if (/^\/[A-Za-z]:/.test(rest)) rest = rest.slice(1);
	return rest;
}
function encodeSqliteUriPath(filePath) {
	const raw = filePath.replace(/\\/g, "/");
	return (raw.startsWith("/") ? "" : "/") + raw.replace(/%/g, "%25").replace(/\?/g, "%3F").replace(/#/g, "%23").replace(/ /g, "%20");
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
async function queryKvRows(dbPath, table, keys, likePrefix) {
	if (!existsSync(dbPath)) return [];
	const escapeSql = (s) => s.replace(/'/g, "''");
	const conds = [];
	if (keys.length > 0) conds.push(`key IN (${keys.map((k) => `'${escapeSql(k)}'`).join(",")})`);
	if (likePrefix) conds.push(`key LIKE '${escapeSql(likePrefix)}%'`);
	if (conds.length === 0) return [];
	const sql = `SELECT key, value FROM ${table} WHERE ${conds.join(" OR ")}`;
	const uri = `file:${encodeSqliteUriPath(dbPath)}?immutable=1`;
	try {
		const mod = await import("node:sqlite");
		if (mod.DatabaseSync) {
			const db = new mod.DatabaseSync(uri, { readOnly: true });
			try {
				return db.prepare(sql).all().map((r) => ({
					key: typeof r.key === "string" ? r.key : String(r.key ?? ""),
					value: typeof r.value === "string" ? r.value : Buffer.isBuffer(r.value) ? r.value.toString("utf8") : String(r.value ?? "")
				})).filter((r) => r.key.length > 0);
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
		], {
			timeout: 6e3,
			maxBuffer: 8388608
		});
		return JSON.parse(stdout || "[]").map((r) => ({
			key: typeof r.key === "string" ? r.key : String(r.key ?? ""),
			value: typeof r.value === "string" ? r.value : String(r.value ?? "")
		})).filter((r) => r.key.length > 0);
	} catch {
		return [];
	}
}
function parseJsonObject(raw) {
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
	} catch {
		return null;
	}
}
function normalizeBubbleRole(typeOrRole) {
	if (typeOrRole === 1 || typeOrRole === "user" || typeOrRole === "human") return "user";
	if (typeOrRole === 2 || typeOrRole === "assistant" || typeOrRole === "ai") return "assistant";
	return null;
}
function extractBubbleText(b) {
	const candidates = [
		b.text,
		b.rawText,
		b.content,
		b.markdown
	];
	for (const c of candidates) if (typeof c === "string" && c.trim()) return c.trim();
	return "";
}
function extractInlineSessions(itemRows) {
	const sessions = [];
	const globalComposerIds = [];
	for (const row of itemRows) {
		const data = parseJsonObject(row.value);
		if (!data) continue;
		if (row.key === "workbench.panel.aichat.view.aichat.chatdata") {
			const tabs = Array.isArray(data.tabs) ? data.tabs : [];
			for (const t of tabs) {
				if (!t || typeof t !== "object") continue;
				const tab = t;
				const sid = typeof tab.tabId === "string" && tab.tabId ? tab.tabId : `tab-${sessions.length}`;
				const title = typeof tab.chatTitle === "string" && tab.chatTitle.trim() ? tab.chatTitle.trim() : null;
				const bubbles = Array.isArray(tab.bubbles) ? tab.bubbles : [];
				const turns = [];
				for (let i = 0; i < bubbles.length; i++) {
					const b = bubbles[i];
					if (!b || typeof b !== "object") continue;
					const bObj = b;
					const role = normalizeBubbleRole(bObj.type ?? bObj.role);
					const text = extractBubbleText(bObj);
					if (!role || !text) continue;
					turns.push({
						id: typeof bObj.bubbleId === "string" ? bObj.bubbleId : `b${i}`,
						role,
						text,
						ts: (typeof bObj.timestamp === "number" || typeof bObj.timestamp === "string" ? bObj.timestamp : null) ?? (typeof bObj.createdAt === "number" || typeof bObj.createdAt === "string" ? bObj.createdAt : null) ?? (typeof tab.lastSendTime === "number" ? tab.lastSendTime : null)
					});
				}
				if (turns.length > 0) sessions.push({
					id: sid,
					title,
					turns
				});
			}
		}
		if (row.key === "composer.composerData") {
			const composers = Array.isArray(data.allComposers) ? data.allComposers : [];
			for (const c of composers) {
				if (!c || typeof c !== "object") continue;
				const comp = c;
				const cid = typeof comp.composerId === "string" ? comp.composerId : "";
				if (!cid) continue;
				const title = typeof comp.name === "string" && comp.name.trim() ? comp.name.trim() : null;
				const conv = Array.isArray(comp.conversation) ? comp.conversation : [];
				if (conv.length > 0) {
					const turns = [];
					for (let i = 0; i < conv.length; i++) {
						const b = conv[i];
						if (!b || typeof b !== "object") continue;
						const bObj = b;
						const role = normalizeBubbleRole(bObj.type ?? bObj.role);
						const text = extractBubbleText(bObj);
						if (!role || !text) continue;
						turns.push({
							id: typeof bObj.bubbleId === "string" ? bObj.bubbleId : `c${i}`,
							role,
							text,
							ts: (typeof bObj.timestamp === "number" || typeof bObj.timestamp === "string" ? bObj.timestamp : null) ?? (typeof bObj.createdAt === "number" || typeof bObj.createdAt === "string" ? bObj.createdAt : null) ?? (typeof comp.lastUpdatedAt === "number" ? comp.lastUpdatedAt : null)
						});
					}
					if (turns.length > 0) {
						sessions.push({
							id: cid,
							title,
							turns
						});
						continue;
					}
				}
				globalComposerIds.push(cid);
			}
		}
	}
	return {
		sessions,
		globalComposerIds
	};
}
async function loadGlobalComposerSession(globalDbPath, composerId) {
	if (!existsSync(globalDbPath)) return null;
	const metaRows = await queryKvRows(globalDbPath, "cursorDiskKV", [`composerData:${composerId}`]);
	const meta = metaRows[0] ? parseJsonObject(metaRows[0].value) : null;
	const title = meta && typeof meta.name === "string" && meta.name.trim() ? meta.name.trim() : null;
	const turns = [];
	if (meta && Array.isArray(meta.conversation) && meta.conversation.length > 0) for (let i = 0; i < meta.conversation.length; i++) {
		const b = meta.conversation[i];
		if (!b || typeof b !== "object") continue;
		const bObj = b;
		const role = normalizeBubbleRole(bObj.type ?? bObj.role);
		const text = extractBubbleText(bObj);
		if (!role || !text) continue;
		turns.push({
			id: typeof bObj.bubbleId === "string" ? bObj.bubbleId : `gc${i}`,
			role,
			text,
			ts: (typeof bObj.createdAt === "number" || typeof bObj.createdAt === "string" ? bObj.createdAt : null) ?? (typeof meta.lastUpdatedAt === "number" ? meta.lastUpdatedAt : null)
		});
	}
	else {
		const bubbleRows = await queryKvRows(globalDbPath, "cursorDiskKV", [], `bubbleId:${composerId}:`);
		for (let i = 0; i < bubbleRows.length; i++) {
			const bObj = parseJsonObject(bubbleRows[i].value);
			if (!bObj) continue;
			const role = normalizeBubbleRole(bObj.type ?? bObj.role);
			const text = extractBubbleText(bObj);
			if (!role || !text) continue;
			turns.push({
				id: typeof bObj.bubbleId === "string" ? bObj.bubbleId : `gb${i}`,
				role,
				text,
				ts: typeof bObj.createdAt === "number" || typeof bObj.createdAt === "string" ? bObj.createdAt : null
			});
		}
	}
	return turns.length > 0 ? {
		id: composerId,
		title,
		turns
	} : null;
}
function getDisabledSet(providerConfig) {
	const raw = providerConfig?.disabled_workspaces;
	if (!Array.isArray(raw)) return /* @__PURE__ */ new Set();
	return new Set(raw.filter((x) => typeof x === "string"));
}
async function discoverWorkspaces(customPaths, providerConfig) {
	const roots = resolveStorageRoots(customPaths, providerConfig);
	const disabled = getDisabledSet(providerConfig);
	const out = [];
	for (const root of roots) {
		let entries;
		try {
			entries = readdirSync(root);
		} catch {
			continue;
		}
		const globalDbPath = join(dirname(root), "globalStorage", "state.vscdb");
		for (const hash of entries.sort()) {
			const wsDir = join(root, hash);
			const dbPath = join(wsDir, "state.vscdb");
			if (!existsSync(dbPath)) continue;
			let folder = null;
			const wsJson = join(wsDir, "workspace.json");
			if (existsSync(wsJson)) try {
				const parsed = JSON.parse(readFileSync(wsJson, "utf8"));
				if (typeof parsed.folder === "string") folder = decodeFileUri(parsed.folder);
				else if (typeof parsed.workspace === "string") folder = decodeFileUri(parsed.workspace);
			} catch {}
			const { sessions, globalComposerIds } = extractInlineSessions(await queryKvRows(dbPath, "ItemTable", ["workbench.panel.aichat.view.aichat.chatdata", "composer.composerData"]));
			const sessionCount = sessions.length + globalComposerIds.length;
			const name = folder ? pathBasename(folder) || hash.slice(0, 8) : `workspace-${hash.slice(0, 8)}`;
			const enabled = !disabled.has(hash) && (!folder || !disabled.has(folder));
			out.push({
				id: hash,
				name,
				folder,
				dbPath,
				globalDbPath,
				sessionCount,
				enabled
			});
		}
	}
	return out;
}
function createCursorProvider(uiDir = locateUiDir()) {
	return {
		id: PROVIDER,
		pkg: "@mirro/agent-provider-cursor",
		version: "0.1.0",
		title: "Cursor",
		description: "只读解析 Cursor Composer / Chat 的 SQLite 工作区存储，支持多 Workspace 勾选。",
		badge: "CR",
		accentColor: "#30B0C7",
		origin: "official",
		defaultEnabled: true,
		ui: {
			mode: "custom",
			uiDir,
			entry: "index.html"
		},
		defaultDirs: () => [defaultCursorWorkspaceStorage()],
		detect: async ({ customPaths, providerConfig }) => {
			const ws = await discoverWorkspaces(customPaths, providerConfig);
			if (ws.length === 0) return {
				detected: false,
				session_files: 0,
				paths: []
			};
			const totalSessions = ws.reduce((sum, w) => sum + w.sessionCount, 0);
			return {
				detected: true,
				session_files: totalSessions > 0 ? totalSessions : ws.length,
				paths: resolveStorageRoots(customPaths, providerConfig)
			};
		},
		pull: async (pCtx) => {
			const workspaces = await discoverWorkspaces(pCtx.customPaths, pCtx.providerConfig);
			for (const ws of workspaces) {
				if (pCtx.signal.aborted) {
					pCtx.report.cancelled = true;
					return;
				}
				if (!ws.enabled) continue;
				if (ws.folder && isExcludedPath(ws.folder, pCtx.mirroRoot, pCtx.config.exclude_paths, pCtx.dshHome)) {
					pCtx.report.self_skipped++;
					continue;
				}
				try {
					const { sessions, globalComposerIds } = extractInlineSessions(await queryKvRows(ws.dbPath, "ItemTable", ["workbench.panel.aichat.view.aichat.chatdata", "composer.composerData"]));
					for (const cid of globalComposerIds) {
						const gSess = await loadGlobalComposerSession(ws.globalDbPath, cid);
						if (gSess) sessions.push(gSess);
					}
					const dbStat = statSync(ws.dbPath);
					const gMtime = existsSync(ws.globalDbPath) ? Math.trunc(statSync(ws.globalDbPath).mtimeMs) : 0;
					const combinedMtime = Math.max(Math.trunc(dbStat.mtimeMs), gMtime);
					const ch = projectChannel(PROVIDER, ws.folder ?? ws.name);
					const tags = ["#Agent会话", pCtx.categoryTagFor(ch)];
					for (const sess of sessions) {
						if (pCtx.signal.aborted) {
							pCtx.report.cancelled = true;
							return;
						}
						const ckey = cursorKey(PROVIDER, `${ws.dbPath}#${sess.id}`);
						const prev = parseCursor(await pCtx.sourceCtx.cursors.get(ckey));
						if (prev && prev.byte_offset === sess.turns.length && prev.mtime_ms === combinedMtime) continue;
						const startIdx = prev && sess.turns.length >= prev.byte_offset ? prev.byte_offset : 0;
						const slice = sess.turns.slice(startIdx);
						pCtx.report.files_scanned = (pCtx.report.files_scanned ?? 0) + 1;
						pCtx.report.conversations++;
						const cur = prev && startIdx > 0 ? { ...prev } : emptyCursor(`${ws.dbPath}#${sess.id}`, sess.id);
						cur.session_id = sess.id;
						cur.cwd = ws.folder;
						cur.ai_title = sess.title ?? cur.ai_title;
						cur.byte_offset = sess.turns.length;
						cur.size = dbStat.size;
						cur.mtime_ms = combinedMtime;
						cur.last_sync_at = nowShanghaiRfc3339();
						const out = [];
						let selfSess = false;
						for (const t of slice) if (t.role === "user" && isMirroPrompt(t.text)) {
							selfSess = true;
							break;
						}
						if (selfSess) {
							pCtx.report.self_skipped++;
							await saveCursor(pCtx.sourceCtx, ckey, cur);
							continue;
						}
						for (const t of slice) {
							const body = truncateText(redactAndCount(t.text, pCtx.config.redact_secrets, pCtx.report), MAX_EVENT_CHARS);
							const ts = normalizeTimestamp(t.ts);
							if (t.role === "user") cur.has_user_input = true;
							out.push(makeEvent(PROVIDER, sess.id, t.id, ch, t.role === "user" ? "user" : PROVIDER, body, tags, ts, t.role, cur));
						}
						await ingestCandidates(pCtx.sourceCtx, out, pCtx.report);
						await saveCursor(pCtx.sourceCtx, ckey, cur);
						pCtx.onProgress({
							conversation: ch,
							message: `已扫描 Cursor 工作区 ${ws.name}（${sess.title ?? sess.id}）`,
							inserted: pCtx.report.inserted,
							skipped: pCtx.report.skipped
						});
					}
				} catch (err) {
					pCtx.report.errors.push(`cursor ${ws.name}: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
		},
		rpc: {
			listWorkspaces: async (_ctx, _params, providerConfig) => {
				const engine = await detectSqliteEngine();
				const workspaces = await discoverWorkspaces(void 0, providerConfig);
				return {
					engine,
					storageRoots: resolveStorageRoots(void 0, providerConfig),
					custom_dirs: Array.isArray(providerConfig.custom_dirs) ? providerConfig.custom_dirs : [],
					workspaces: workspaces.map((w) => ({
						id: w.id,
						name: w.name,
						folder: w.folder,
						sessionCount: w.sessionCount,
						enabled: w.enabled
					}))
				};
			},
			saveWorkspaces: async (_ctx, params) => {
				return {
					ok: true,
					__saveConfig: {
						disabled_workspaces: Array.isArray(params.disabled_workspaces) ? params.disabled_workspaces.filter((x) => typeof x === "string") : [],
						custom_dirs: Array.isArray(params.custom_dirs) ? params.custom_dirs.filter((x) => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()) : []
					}
				};
			}
		}
	};
}
function apply(ctx) {
	ctx.effect(() => ctx.mirro.agentSessions.register(createCursorProvider()), "mirro-agent-provider:cursor");
}
export { PROVIDER, apply, createCursorProvider, defaultCursorWorkspaceStorage, inject, name };
