import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
// src/dws.ts
/** Pure TypeScript DingTalk connector backed by the official `dws` CLI. */
const SOURCE_TYPE = "dingtalk";
const CONNECTOR_ID = "dingtalk/dws";
const TITLE = "钉钉";
const PAGE_SIZE = 50;
const MAX_PAGES = 400;
const PAGE_DELAY_MS = 120;
const CALL_TIMEOUT_MS = 6e4;
const DOWNLOAD_TIMEOUT_MS = 3e5;
const MAX_MEDIA_BYTES = 52428800;
const MEDIA_CONCURRENCY = 4;
const DETAIL_BATCH = 30;
const OVERLAP_MS = 864e5;
const ALL_HISTORY_START_MS = Date.UTC(1999, 11, 31, 16, 0, 0);
const TOOL_SETUP = {
	summary: "钉钉官方命令行工具（需要 Node.js，请只使用官方包）",
	install_command: "npm install -g dingtalk-workspace-cli",
	login_command: "dws auth login",
	guide_url: "https://open.dingtalk.com/document/development/dingtalk-dws-cli-install-guide"
};
var DwsError = class extends Error {
	category;
	reason;
	isTimeout;
	constructor(message, category = "", reason = "", isTimeout = false) {
		super(message);
		this.category = category;
		this.reason = reason;
		this.isTimeout = isTimeout;
		this.name = "DwsError";
	}
	get isAuth() {
		return this.category === "auth" || this.reason.includes("auth") || this.reason.includes("token") || this.message.includes("AUTH_TOKEN_EXPIRED") || this.message.includes("USER_TOKEN_ILLEGAL") || this.message.includes("Token");
	}
	get isUnsupported() {
		return this.category === "discovery" || [
			"unknown_subcommand",
			"unknown_command",
			"unknown_flag"
		].includes(this.reason) || this.message.includes("unknown subcommand") || this.message.includes("unknown command") || this.message.includes("unknown flag");
	}
};
let cachedProgram;
let cachedVersion;
let cachedReadiness = null;
function candidateBins() {
	const names = process.platform === "win32" ? [
		"dws.cmd",
		"dws.exe",
		"dws.bat",
		"dws"
	] : ["dws"];
	const pathDirs = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").filter(Boolean);
	const extraDirs = [
		join(homedir(), ".local", "bin"),
		"/opt/homebrew/bin",
		"/usr/local/bin",
		join(homedir(), ".nvm", "current", "bin")
	];
	const dirs = [.../* @__PURE__ */ new Set([...pathDirs, ...extraDirs])];
	const out = [];
	for (const d of dirs) for (const n of names) out.push(join(d, n));
	return out;
}
function execText(file, args, timeoutMs, cwd) {
	return new Promise((resolve) => {
		const extraPath = [
			dirname(file),
			"/opt/homebrew/bin",
			"/usr/local/bin",
			process.env.PATH ?? ""
		].filter(Boolean).join(":");
		execFile(file, args, {
			cwd,
			timeout: timeoutMs,
			maxBuffer: 16777216,
			env: {
				...process.env,
				PATH: extraPath
			}
		}, (err, stdout, stderr) => {
			const timedOut = Boolean(err?.killed);
			resolve({
				ok: !err,
				stdout: String(stdout ?? ""),
				stderr: String(stderr ?? ""),
				timedOut
			});
		});
	});
}
async function locateDwsAsync() {
	if (cachedProgram !== void 0) return cachedProgram;
	for (const cand of candidateBins()) if (existsSync(cand)) {
		cachedProgram = cand;
		return cand;
	}
	if (process.platform !== "win32") {
		const res = await execText(process.env.SHELL || "/bin/zsh", ["-lc", "command -v dws"], 3e3);
		const found = res.stdout.trim().split("\n").pop()?.trim();
		if (res.ok && found && existsSync(found)) {
			cachedProgram = found;
			return found;
		}
	}
	cachedProgram = null;
	return null;
}
function parseEmbeddedJson(text) {
	const iObj = text.indexOf("{");
	const iArr = text.indexOf("[");
	const idx = iObj === -1 ? iArr : iArr === -1 ? iObj : Math.min(iObj, iArr);
	if (idx === -1) return null;
	const slice = text.slice(idx).trim();
	try {
		const parsed = JSON.parse(slice);
		return Array.isArray(parsed) ? { result: parsed } : parsed;
	} catch {
		return null;
	}
}
function errorFromJson(v) {
	const errObj = v.error && typeof v.error === "object" ? v.error : null;
	if (errObj) return new DwsError(String(errObj.message ?? "dws error"), String(errObj.category ?? ""), String(errObj.reason ?? ""));
	const reason = String(v.reason ?? v.code ?? "");
	return new DwsError(String(v.message ?? "dws error"), "", reason);
}
async function runDws(args, opts) {
	const bin = await locateDwsAsync();
	if (!bin) throw new DwsError("未检测到 dws");
	const res = await execText(bin, [
		...args,
		"--format",
		"json"
	], opts?.timeoutMs ?? CALL_TIMEOUT_MS, opts?.cwd);
	if (res.timedOut) throw new DwsError("dws 调用超时", "", "", true);
	const outJson = parseEmbeddedJson(res.stdout);
	if (outJson) {
		if (outJson.error || outJson.success === false) throw errorFromJson(outJson);
		if (!res.ok) throw new DwsError(`dws 失败: ${(res.stderr || res.stdout).slice(-240)}`);
		return outJson;
	}
	const errJson = parseEmbeddedJson(res.stderr);
	if (errJson) throw errorFromJson(errJson);
	if (res.ok) throw new DwsError(`dws 输出不是 JSON: ${res.stdout.slice(-240)}`);
	throw new DwsError(`dws 失败: ${res.stderr.slice(-240)}`);
}
async function getDwsVersion() {
	if (cachedVersion !== void 0) return cachedVersion;
	const bin = await locateDwsAsync();
	if (!bin) {
		cachedVersion = null;
		return null;
	}
	cachedVersion = ((await execText(bin, ["--version"], 15e3)).stdout.split("version")[1]?.trim().split(/\s+/)[0] ?? null) || null;
	return cachedVersion;
}
function resetDwsCache() {
	cachedProgram = void 0;
	cachedVersion = void 0;
	cachedReadiness = null;
}
function firstStr(obj, keys) {
	if (!obj || typeof obj !== "object") return void 0;
	const rec = obj;
	for (const k of keys) {
		const v = rec[k];
		if (typeof v === "string" && v.trim() !== "") return v;
	}
}
function rowsOf(v) {
	const keys = [
		"result",
		"results",
		"messages",
		"items",
		"data",
		"list",
		"groups"
	];
	const buckets = [
		v,
		v.body,
		v.result
	];
	for (const b of buckets) {
		if (!b || typeof b !== "object") continue;
		const rec = b;
		for (const k of keys) if (Array.isArray(rec[k])) return rec[k];
	}
	return [];
}
function messagesOf(p) {
	const buckets = [p, p.result];
	for (const b of buckets) {
		if (!b || typeof b !== "object") continue;
		const rec = b;
		if (Array.isArray(rec.messages)) return rec.messages;
		if (Array.isArray(b)) return b;
	}
	return [];
}
function parseDwsTimeMs(raw) {
	if (!raw) return null;
	const s = raw.trim();
	if (!s) return null;
	if (/^\d+$/.test(s)) {
		const n = Number(s);
		return n > 1e11 ? n : n * 1e3;
	}
	const naive = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/.exec(s);
	if (naive?.[1] && naive?.[2]) {
		const ms = Date.parse(`${naive[1]}T${naive[2]}+08:00`);
		return Number.isFinite(ms) ? ms : null;
	}
	const ms = Date.parse(s);
	return Number.isFinite(ms) ? ms : null;
}
function formatShanghaiIso(ms) {
	const d = new Date(ms + 288e5);
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
}
function formatShanghaiArg(ms) {
	const d = new Date(ms + 288e5);
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
function tokenLen(s) {
	const m = /[\s"'\],)}<]/.exec(s);
	return m ? m.index : s.length;
}
function tokenAfter(text, marker) {
	const idx = text.indexOf(marker);
	if (idx === -1) return void 0;
	const rest = text.slice(idx + marker.length).trimStart();
	const tok = rest.slice(0, tokenLen(rest));
	return tok ? tok : void 0;
}
function composeText(msgType, raw) {
	let ph = "";
	if (msgType.includes("picture") || msgType.includes("image")) ph = "[图片]";
	else if (msgType.includes("audio") || msgType.includes("voice")) ph = "[语音]";
	else if (msgType.includes("video")) ph = "[视频]";
	else if (msgType.includes("file")) ph = "[文件]";
	else return raw.trim();
	let cleaned = raw.replace(/<\/?imageContent>/g, " ");
	for (const mk of [
		"http://",
		"https://",
		"mediaId=",
		"fileId:"
	]) {
		let pos = cleaned.indexOf(mk);
		while (pos !== -1) {
			const after = cleaned.slice(pos + mk.length);
			const trimmed = after.trimStart();
			const skip = mk.length + (after.length - trimmed.length) + tokenLen(trimmed);
			cleaned = `${cleaned.slice(0, pos)} ${cleaned.slice(pos + skip)}`;
			pos = cleaned.indexOf(mk);
		}
	}
	const rest = cleaned.split(/\s+/).filter(Boolean).join(" ");
	if (!rest) return ph;
	if (rest.startsWith("[")) return rest;
	return `${ph} ${rest}`;
}
function parseDwsMessage(m) {
	const ms = parseDwsTimeMs(firstStr(m, [
		"createTime",
		"createAt",
		"create_time",
		"createdAt"
	]));
	if (ms === null) return null;
	const msgType = (firstStr(m, [
		"messageType",
		"msgType",
		"type"
	]) ?? "").toLowerCase();
	const content = m.content;
	const raw = typeof m.text === "string" ? m.text : typeof content === "string" ? content : content && typeof content === "object" ? String(content.text ?? "") : "";
	const media = [];
	const refs = [...Array.isArray(m.resourceRefs) ? m.resourceRefs : [], ...content && typeof content === "object" ? [content] : []];
	for (const r of refs) {
		const mid = firstStr(r, ["mediaId", "media_id"]);
		if (mid) media.push({
			kind: "media",
			id: mid
		});
		else {
			const fid = firstStr(r, [
				"fileId",
				"file_id",
				"dentryId"
			]);
			if (fid) media.push({
				kind: "drive",
				id: fid,
				name: firstStr(r, [
					"name",
					"fileName",
					"title"
				])
			});
		}
	}
	if (!media.some((x) => x.kind === "media")) {
		const mid = tokenAfter(raw, "mediaId=");
		if (mid) media.push({
			kind: "media",
			id: mid
		});
	}
	if (!media.some((x) => x.kind === "drive")) {
		const fid = tokenAfter(raw, "fileId:");
		if (fid) {
			let name;
			const sIdx = raw.indexOf("[文件]");
			if (sIdx !== -1) {
				const sub = raw.slice(sIdx + 4);
				const eIdx = sub.indexOf("fileId:");
				if (eIdx > 0) name = sub.slice(0, eIdx).trim() || void 0;
			}
			media.push({
				kind: "drive",
				id: fid,
				name
			});
		}
	}
	const isPic = msgType.includes("picture") || msgType.includes("image");
	const filtered = media.filter((x) => isPic || x.kind === "drive");
	return {
		sender: firstStr(m, [
			"sender",
			"senderName",
			"senderNick",
			"nick",
			"senderId"
		]),
		text: composeText(msgType, raw),
		media: filtered,
		occurredAt: formatShanghaiIso(ms),
		occurredAtMs: ms
	};
}
async function checkReadiness(runner = runDws, force = false) {
	if (!force && cachedReadiness) return cachedReadiness;
	if (!await locateDwsAsync()) {
		const res = {
			readiness: { state: "tool_missing" },
			version: null
		};
		cachedReadiness = res;
		return res;
	}
	const version = await getDwsVersion();
	let readiness = { state: "ready" };
	try {
		await runner([
			"chat",
			"search",
			"--query",
			"mirro-connectivity-check",
			"--limit",
			"1"
		]);
	} catch (err) {
		const e = err instanceof DwsError ? err : new DwsError(err instanceof Error ? err.message : String(err));
		try {
			if ((await runner(["auth", "status"])).authenticated === false) readiness = { state: "not_logged_in" };
		} catch {}
		if (readiness.state === "ready") {
			if (e.isAuth) readiness = { state: "not_logged_in" };
			else if (e.isUnsupported) readiness = {
				state: "unsupported",
				message: `${e.message}（可能是当前企业未开通该能力或 dws 版本过旧）`
			};
			else readiness = {
				state: "error",
				message: e.message
			};
		}
	}
	const result = {
		readiness,
		version
	};
	cachedReadiness = result;
	return result;
}
async function getStatus(ctx, force = false) {
	if (force) resetDwsCache();
	const [cfg, cursors, ready] = await Promise.all([
		ctx.config.get(),
		ctx.cursors.list(),
		checkReadiness(runDws, force)
	]);
	const conversations = (cfg.conversations ?? []).map((conv) => ({
		...conv,
		cursor: cursors[conv.key] ?? null
	}));
	return {
		source: SOURCE_TYPE,
		id: CONNECTOR_ID,
		title: TITLE,
		readiness: ready.readiness,
		version: ready.version,
		setup: TOOL_SETUP,
		conversations
	};
}
async function searchConversations(query, runner = runDws) {
	const q = query.trim();
	if (!q) return [];
	const [groups, people] = await Promise.all([runner([
		"chat",
		"search",
		"--query",
		q,
		"--limit",
		"20"
	]), runner([
		"contact",
		"user",
		"search",
		"--query",
		q
	]).catch(() => ({}))]);
	const out = [];
	for (const r of rowsOf(groups)) {
		const key = firstStr(r, [
			"openConversationId",
			"conversationId",
			"openConversationID",
			"id"
		]);
		const title = firstStr(r, [
			"name",
			"title",
			"groupName",
			"conversationName",
			"groupTitle",
			"nick"
		]);
		if (key && title) out.push({
			kind: "group",
			key,
			title,
			enabled: true,
			subtitle: null
		});
	}
	for (const r of rowsOf(people)) {
		const key = firstStr(r, [
			"userId",
			"userid",
			"user_id"
		]);
		const title = firstStr(r, [
			"name",
			"nick",
			"fullName",
			"realName"
		]);
		if (key && title) out.push({
			kind: "direct",
			key,
			title,
			enabled: true,
			subtitle: firstStr(r, [
				"title",
				"orgName",
				"deptName",
				"position"
			]) ?? null
		});
	}
	return out;
}
async function describeConversations(candidates, runner = runDws) {
	const out = candidates.map((c) => ({ ...c }));
	const directIdx = out.map((c, i) => c.kind === "direct" ? i : -1).filter((i) => i >= 0);
	for (let start = 0; start < directIdx.length; start += DETAIL_BATCH) {
		const chunk = directIdx.slice(start, start + DETAIL_BATCH);
		const details = await runner([
			"contact",
			"user",
			"get",
			"--ids",
			chunk.map((i) => out[i].key).join(",")
		]);
		const map = /* @__PURE__ */ new Map();
		for (const row of rowsOf(details)) {
			const m = row.orgEmployeeModel;
			if (!m) continue;
			const uid = firstStr(m, ["userId", "orgUserId"]);
			if (!uid) continue;
			const dept = firstStr((Array.isArray(m.depts) ? m.depts : [])[0], ["deptName"]);
			const jobNo = firstStr(m, ["jobNumber"]);
			const orgTitle = firstStr(m, ["orgTitle"]);
			const parts = [
				jobNo ? `工号 ${jobNo}` : "",
				dept ?? "",
				orgTitle ?? ""
			].filter(Boolean);
			map.set(uid, parts.join(" · "));
		}
		for (const i of chunk) {
			const s = map.get(out[i].key);
			if (s) out[i].subtitle = s;
		}
	}
	return out;
}
async function detectMe(runner = runDws) {
	const out = await runner(["auth", "status"]);
	return firstStr(out, [
		"user_name",
		"userName",
		"name"
	]) ?? firstStr(out.result, [
		"user_name",
		"userName",
		"name"
	]) ?? null;
}
function safeName(raw) {
	return raw.replace(/[^a-zA-Z0-9._\- \u4e00-\u9fa5]/g, "_").replace(/^\.+|\.+$/g, "").trim().slice(0, 80) || "file";
}
function sniffExtension(path) {
	const head = readFileSync(path).subarray(0, 12);
	let ext = "";
	if (head[0] === 137 && head[1] === 80 && head[2] === 78 && head[3] === 71) ext = "png";
	else if (head[0] === 255 && head[1] === 216 && head[2] === 255) ext = "jpg";
	else if (head[0] === 71 && head[1] === 73 && head[2] === 70 && head[3] === 56) ext = "gif";
	else if (head[0] === 82 && head[1] === 73 && head[2] === 70 && head[3] === 70 && head.subarray(8, 12).toString("ascii") === "WEBP") ext = "webp";
	else if (head[0] === 37 && head[1] === 80 && head[2] === 68 && head[3] === 70) ext = "pdf";
	if (!ext) return path;
	const next = path.replace(/\.[^/.]+$/, "") + `.${ext}`;
	renameSync(path, next);
	return next;
}
async function downloadMedia(runner, media, cid, mid, staging) {
	let filePath;
	if (media.kind === "media") {
		const n = `${safeName(mid)}.download`;
		await runner([
			"chat",
			"message",
			"download-media",
			"--type",
			"mediaId",
			"--resource-id",
			media.id,
			"--message-id",
			mid,
			"--open-conversation-id",
			cid,
			"--output",
			n
		], {
			cwd: staging,
			timeoutMs: DOWNLOAD_TIMEOUT_MS
		});
		filePath = sniffExtension(join(staging, n));
	} else {
		const fnm = safeName(media.name ?? media.id);
		await runner([
			"drive",
			"download",
			"--node",
			media.id,
			"--output",
			fnm,
			"--overwrite"
		], {
			cwd: staging,
			timeoutMs: DOWNLOAD_TIMEOUT_MS
		});
		filePath = join(staging, fnm);
	}
	const sz = statSync(filePath).size;
	if (sz === 0 || sz > MAX_MEDIA_BYTES) {
		rmSync(filePath, { force: true });
		return null;
	}
	return filePath;
}
function matchesConversation(conv, targets) {
	if (targets && targets.length > 0) return targets.includes(conv.key) || targets.includes(conv.title);
	return conv.enabled !== false;
}
async function pullDingTalk(ctx, params = {}, opts = {}) {
	const runner = opts.runner ?? runDws;
	const signal = opts.signal;
	const onProgress = opts.onProgress ?? (() => {});
	const report = {
		conversations: 0,
		inserted: 0,
		skipped: 0,
		media_saved: 0,
		media_failed: 0,
		redacted: 0,
		self_skipped: 0,
		errors: []
	};
	const cfg = await ctx.config.get();
	const targets = params.conversations?.length ? params.conversations : params.channels;
	const convs = (cfg.conversations ?? []).filter((c) => matchesConversation(c, targets));
	if (convs.length === 0) {
		if (targets?.length) report.errors.push(`未在已配置的钉钉会话中找到目标会话（${targets.join("、")}）`);
		return report;
	}
	const staging = mkdtempSync(join(tmpdir(), "mirro-dws-"));
	mkdirSync(staging, { recursive: true });
	const startedMs = Date.now();
	const explicitSinceMs = parseDwsTimeMs(params.since);
	const explicitUntilMs = parseDwsTimeMs(params.until);
	const explicitRange = explicitSinceMs !== null || explicitUntilMs !== null;
	const firstWindowDays = params.all ? null : params.first_window_days ?? params.days ?? 7;
	try {
		for (const conv of convs) {
			if (signal?.aborted) {
				report.cancelled = true;
				break;
			}
			try {
				const prevCursorMs = parseDwsTimeMs(await ctx.cursors.get(conv.key));
				const sinceMs = explicitSinceMs !== null ? explicitSinceMs : explicitUntilMs !== null ? ALL_HISTORY_START_MS : prevCursorMs !== null ? prevCursorMs - OVERLAP_MS : firstWindowDays ? startedMs - Math.max(1, firstWindowDays) * 86400 * 1e3 : ALL_HISTORY_START_MS;
				const upperMs = explicitUntilMs !== null ? Math.min(explicitUntilMs, startedMs) : startedMs;
				const keepCursor = (candMs) => formatShanghaiIso(prevCursorMs !== null && prevCursorMs > candMs ? prevCursorMs : candMs);
				const backwards = conv.kind === "direct";
				let anchorMs = backwards ? upperMs : sinceMs;
				let directCid = null;
				let page = 0;
				let finishedCursor = null;
				while (true) {
					if (signal?.aborted) {
						report.cancelled = true;
						break;
					}
					page += 1;
					onProgress({
						conversation: conv.title,
						message: `拉取第 ${page} 页`,
						inserted: report.inserted,
						skipped: report.skipped
					});
					const timeArg = formatShanghaiArg(anchorMs);
					const args = conv.kind === "group" ? [
						"chat",
						"message",
						"list",
						"--group",
						conv.key,
						"--time",
						timeArg,
						"--direction",
						"newer",
						"--limit",
						String(PAGE_SIZE)
					] : conv.kind === "direct" ? [
						"chat",
						"message",
						"list-direct",
						"--user",
						conv.key,
						"--time",
						timeArg,
						"--direction",
						"older",
						"--limit",
						String(PAGE_SIZE)
					] : null;
					if (!args) throw new Error("钉钉连接器不支持 project 类型会话");
					const out = await runner(args);
					const messages = messagesOf(out);
					let reachedStart = false;
					let reachedEnd = false;
					const cands = [];
					for (const m of messages) {
						const parsed = parseDwsMessage(m);
						const mid = firstStr(m, ["messageId", "openMessageId"]) ?? "";
						if (!parsed || !mid) {
							report.skipped += 1;
							continue;
						}
						if (backwards && parsed.occurredAtMs < sinceMs) {
							reachedStart = true;
							continue;
						}
						if (!backwards && parsed.occurredAtMs > upperMs) {
							reachedEnd = true;
							continue;
						}
						if (backwards && parsed.occurredAtMs > upperMs) continue;
						cands.push({
							mid,
							parsed,
							rawCid: firstStr(m, ["openConversationId", "conversationId"])
						});
					}
					const existing = new Set(await ctx.bridge.existingExternalIds(SOURCE_TYPE, cands.map((c) => c.mid)));
					const seen = /* @__PURE__ */ new Set();
					const toInsert = [];
					for (const item of cands) if (existing.has(item.mid) || seen.has(item.mid)) report.skipped += 1;
					else {
						seen.add(item.mid);
						toInsert.push(item);
					}
					if (conv.kind === "direct" && !directCid && toInsert.some((x) => x.parsed.media.length > 0 && !x.rawCid)) {
						const info = await runner([
							"chat",
							"conversation-info",
							"--user",
							conv.key
						]);
						directCid = firstStr(info, ["openConversationId", "conversationId"]) ?? firstStr(info.result, ["openConversationId", "conversationId"]) ?? null;
					}
					const downloaded = toInsert.map(() => []);
					const jobs = [];
					toInsert.forEach((item, idx) => {
						const cid = conv.kind === "group" ? conv.key : item.rawCid ?? directCid ?? "";
						for (const media of item.parsed.media) jobs.push({
							idx,
							media,
							cid,
							mid: item.mid
						});
					});
					for (let i = 0; i < jobs.length; i += MEDIA_CONCURRENCY) {
						if (signal?.aborted) {
							report.cancelled = true;
							break;
						}
						const slice = jobs.slice(i, i + MEDIA_CONCURRENCY);
						(await Promise.allSettled(slice.map((j) => downloadMedia(runner, j.media, j.cid, j.mid, staging)))).forEach((r, k) => {
							const job = slice[k];
							if (r.status === "fulfilled" && r.value) {
								report.media_saved += 1;
								downloaded[job.idx].push(r.value);
							} else {
								report.media_failed += 1;
								if (r.status === "rejected") report.errors.push(`${conv.title}: 媒体下载失败（${r.reason instanceof Error ? r.reason.message : String(r.reason)}）`);
							}
						});
					}
					const batch = toInsert.map((item, idx) => ({
						external_id: item.mid,
						source_type: SOURCE_TYPE,
						source_channel: conv.title,
						sender: item.parsed.sender,
						content_text: item.parsed.text,
						media_paths: downloaded[idx],
						tags: ["#IM", "#工作"],
						occurred_at: item.parsed.occurredAt,
						canonical_channel: conv.key,
						content_kind: "message"
					}));
					if (batch.length > 0) {
						const res = await ctx.ingest(batch);
						report.inserted += res.inserted;
						report.skipped += res.skipped;
					}
					for (const files of downloaded) for (const f of files) rmSync(f, { force: true });
					const resObj = out.result && typeof out.result === "object" ? out.result : void 0;
					if (!(typeof out.hasMore === "boolean" ? out.hasMore : typeof resObj?.hasMore === "boolean" ? resObj.hasMore : messages.length >= PAGE_SIZE) || reachedStart || explicitRange && reachedEnd) {
						finishedCursor = keepCursor(upperMs);
						break;
					}
					if (page >= MAX_PAGES) {
						report.errors.push(`${conv.title}: 达到单次上限（${MAX_PAGES} 页），进度已保存`);
						finishedCursor = keepCursor(anchorMs);
						break;
					}
					if (backwards) {
						const times = messages.map((m) => parseDwsTimeMs(firstStr(m, [
							"createTime",
							"createAt",
							"create_time",
							"createdAt"
						]))).filter((t) => t !== null);
						const oldest = times.length ? Math.min(...times) : null;
						if (oldest === null) throw new Error("消息没有可用的时间，无法继续翻页");
						if (oldest <= sinceMs) {
							finishedCursor = keepCursor(upperMs);
							break;
						}
						anchorMs = oldest < anchorMs ? oldest : anchorMs - 1e3;
					} else {
						const nextStr = firstStr(out.nextPage, ["time", "nextTime"]) ?? firstStr(out.next, ["time", "nextTime"]) ?? firstStr(out, ["nextTime", "nextPageTime"]);
						const lastMsgMs = messages.length ? parseDwsTimeMs(firstStr(messages[messages.length - 1], [
							"createTime",
							"createAt",
							"create_time",
							"createdAt"
						])) : null;
						const nextMs = nextStr ? parseDwsTimeMs(nextStr) : lastMsgMs !== null ? lastMsgMs + 1e3 : null;
						if (nextMs === null || nextMs <= anchorMs) throw new Error("翻页边界没有推进，已停止以避免死循环");
						anchorMs = nextMs;
					}
					await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
				}
				if (finishedCursor) {
					report.conversations += 1;
					await ctx.cursors.set(conv.key, finishedCursor);
				}
			} catch (err) {
				report.errors.push(`${conv.title}: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	} finally {
		rmSync(staging, {
			recursive: true,
			force: true
		});
	}
	return report;
}
// src/index.ts
const name = "mirro-source-dingtalk";
const inject = ["mirro"];
function locateUiDir() {
	const here = dirname(fileURLToPath(import.meta.url));
	return resolve(here, "..", "ui");
}
function createDingTalkPlugin(uiDir = locateUiDir()) {
	return {
		id: SOURCE_TYPE,
		pkg: "@mirro/source-dingtalk",
		version: "0.1.0",
		title: "钉钉工作消息",
		description: "通过本机 dws CLI 采集钉钉群聊与私聊消息，支持模糊找人与部门补全。",
		badge: "钉",
		accentColor: "#007AFF",
		category: "im",
		defaultTag: "#IM",
		capabilities: [
			"pull",
			"conversations",
			"detect_me",
			"media",
			"time_range"
		],
		ui: {
			mode: "custom",
			uiDir: join(uiDir),
			entry: "index.html"
		},
		status: (ctx, opts) => getStatus(ctx, opts?.force ?? false),
		searchConversations: (_ctx, query) => searchConversations(query),
		describeConversations: (_ctx, items) => describeConversations(items),
		detectMe: () => detectMe(),
		pull: async (ctx, params, signalOrHooks) => {
			const isHooks = signalOrHooks && "onProgress" in signalOrHooks;
			return pullDingTalk(ctx, params ?? {}, {
				signal: isHooks ? signalOrHooks.signal : signalOrHooks,
				onProgress: isHooks ? signalOrHooks.onProgress : void 0
			});
		},
		rpc: {
			redetect: async (ctx) => {
				resetDwsCache();
				return getStatus(ctx, true);
			},
			search: async (_ctx, params) => {
				return searchConversations(typeof params.query === "string" ? params.query : "");
			},
			describe: async (_ctx, params) => {
				return describeConversations(Array.isArray(params.candidates) ? params.candidates : []);
			},
			detectMe: async () => ({ name: await detectMe() }),
			saveMe: async (ctx, params) => {
				const n = typeof params.name === "string" ? params.name.trim() : "";
				await ctx.config.setMe(n || null);
				return {
					ok: true,
					name: n || null
				};
			}
		}
	};
}
function apply(ctx) {
	ctx.effect(() => ctx.mirro.sources.register(createDingTalkPlugin()), "mirro-source-dingtalk");
}
export { CONNECTOR_ID, DwsError, SOURCE_TYPE, TITLE, TOOL_SETUP, apply, checkReadiness, createDingTalkPlugin, describeConversations, detectMe, formatShanghaiIso, getDwsVersion, getStatus, inject, name, parseDwsMessage, parseDwsTimeMs, pullDingTalk, resetDwsCache, runDws, searchConversations };
