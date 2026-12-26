import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
// src/helper.ts
/** Thin process wrapper around the standalone `mirro-wechat-helper` binary. */
const HELPER_NAME = process.platform === "win32" ? "mirro-wechat-helper.exe" : "mirro-wechat-helper";
function resolveHelperBin() {
	const explicit = process.env.MIRRO_WECHAT_HELPER_BIN?.trim();
	if (explicit && existsSync(explicit)) return explicit;
	const here = dirname(fileURLToPath(import.meta.url));
	const candidates = [
		resolve(here, "..", "bin", HELPER_NAME),
		resolve(here, "../../../../target/release", HELPER_NAME),
		resolve(here, "../../../../target/debug", HELPER_NAME)
	];
	for (const c of candidates) if (existsSync(c)) return c;
	return null;
}
function parseNdjsonLine(line) {
	const t = line.trim();
	if (!t) return null;
	try {
		return JSON.parse(t);
	} catch {
		return null;
	}
}
async function runHelperJson(args, opts = {}) {
	const bin = opts.bin ?? resolveHelperBin();
	if (!bin) throw new Error("未找到 mirro-wechat-helper 驱动二进制，请先编译或安装完整版微信插件包");
	return new Promise((resolveCall, rejectCall) => {
		const child = spawn(bin, args, { stdio: [
			"pipe",
			"pipe",
			"pipe"
		] });
		let stdout = "";
		let stderr = "";
		let settled = false;
		const finish = (err, val) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			opts.signal?.removeEventListener("abort", onAbort);
			if (err) rejectCall(err);
			else resolveCall(val);
		};
		const onAbort = () => {
			try {
				child.kill("SIGTERM");
			} catch {}
			finish(/* @__PURE__ */ new Error("操作已取消"));
		};
		opts.signal?.addEventListener("abort", onAbort, { once: true });
		const timer = opts.timeoutMs ? setTimeout(() => {
			try {
				child.kill("SIGTERM");
			} catch {}
			finish(/* @__PURE__ */ new Error(`mirro-wechat-helper 超时 (${opts.timeoutMs}ms)`));
		}, opts.timeoutMs) : void 0;
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", (err) => finish(err));
		child.on("close", (code) => {
			if (code !== 0) {
				finish(new Error(stderr.trim() || stdout.trim() || `helper exited with code ${code}`));
				return;
			}
			try {
				finish(void 0, JSON.parse(stdout.trim() || "null"));
			} catch (err) {
				finish(/* @__PURE__ */ new Error(`Invalid JSON from helper: ${stdout.slice(0, 200)}`));
			}
		});
		if (opts.stdinJson !== void 0) child.stdin.write(JSON.stringify(opts.stdinJson));
		child.stdin.end();
	});
}
async function runHelperStream(args, opts = {}) {
	const bin = opts.bin ?? resolveHelperBin();
	if (!bin) throw new Error("未找到 mirro-wechat-helper 驱动二进制，请先编译或安装完整版微信插件包");
	return new Promise((resolveCall, rejectCall) => {
		const child = spawn(bin, args, { stdio: [
			"pipe",
			"pipe",
			"pipe"
		] });
		opts.onChild?.(child);
		let buf = "";
		let stderr = "";
		let finalResult = null;
		let settled = false;
		const finish = (err, val) => {
			if (settled) return;
			settled = true;
			opts.signal?.removeEventListener("abort", onAbort);
			if (err) rejectCall(err);
			else resolveCall(val);
		};
		const onAbort = () => {
			try {
				child.kill("SIGTERM");
			} catch {}
			finish(/* @__PURE__ */ new Error("操作已取消"));
		};
		opts.signal?.addEventListener("abort", onAbort, { once: true });
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			buf += chunk;
			let idx = buf.indexOf("\n");
			while (idx !== -1) {
				const line = buf.slice(0, idx);
				buf = buf.slice(idx + 1);
				const parsed = parseNdjsonLine(line);
				if (parsed?.type === "progress") opts.onProgress?.(parsed.data);
				else if (parsed?.type === "result") finalResult = parsed;
				idx = buf.indexOf("\n");
			}
		});
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", (err) => finish(err));
		child.on("close", (code) => {
			if (buf.trim()) {
				const parsed = parseNdjsonLine(buf);
				if (parsed?.type === "result") finalResult = parsed;
			}
			if (finalResult) {
				if (finalResult.ok) finish(void 0, finalResult.data);
				else finish(new Error(finalResult.error || "操作失败"));
				return;
			}
			finish(new Error(stderr.trim() || `helper exited with code ${code}`));
		});
		if (opts.stdinJson !== void 0) child.stdin.write(JSON.stringify(opts.stdinJson));
		child.stdin.end();
	});
}
function buildSaveConfigInvocation(root, payload) {
	return {
		args: [
			"save-config",
			"--root",
			root
		],
		stdinJson: {
			data_dir: payload.data_dir ?? null,
			account: payload.account ?? null,
			key_hex: payload.key_hex ?? null
		}
	};
}
function asPullProgress(data) {
	const o = data ?? {};
	return {
		conversation: typeof o.conversation === "string" ? o.conversation : null,
		message: typeof o.message === "string" ? o.message : "",
		inserted: typeof o.inserted === "number" ? o.inserted : 0,
		skipped: typeof o.skipped === "number" ? o.skipped : 0
	};
}
// src/index.ts
const name = "mirro-source-wechat";
const inject = ["mirro"];
const SOURCE_TYPE = "wechat";
function locateUiDir() {
	const here = dirname(fileURLToPath(import.meta.url));
	return resolve(here, "..", "ui");
}
function createWeChatPlugin(uiDir = locateUiDir()) {
	let captureChild = null;
	return {
		id: SOURCE_TYPE,
		pkg: "@mirro/source-wechat",
		version: "0.1.0",
		title: "微信本地采集",
		description: "读取本机微信 4.x SQLCipher 消息、图片/语音/表情，支持一键抓密钥与备注归一。",
		badge: "微",
		accentColor: "#34C759",
		category: "im",
		defaultTag: "#IM",
		capabilities: [
			"pull",
			"conversations",
			"detect_me",
			"media",
			"time_range",
			"reconcile_names"
		],
		ui: {
			mode: "custom",
			uiDir,
			entry: "index.html"
		},
		status: (ctx, opts) => {
			const args = [
				"status",
				"--root",
				ctx.root
			];
			if (opts?.force) args.push("--force");
			return runHelperJson(args, { timeoutMs: 2e4 });
		},
		searchConversations: (ctx, query) => runHelperJson([
			"search",
			"--root",
			ctx.root,
			"--query",
			query
		], { timeoutMs: 3e4 }),
		detectMe: async (ctx) => {
			return (await runHelperJson([
				"me",
				"--root",
				ctx.root
			], { timeoutMs: 15e3 })).name ?? null;
		},
		pull: async (ctx, params, signalOrHooks) => {
			const isHooks = signalOrHooks && "onProgress" in signalOrHooks;
			const signal = isHooks ? signalOrHooks.signal : signalOrHooks;
			const onProgress = isHooks ? signalOrHooks.onProgress : () => {};
			return runHelperStream([
				"pull",
				"--root",
				ctx.root
			], {
				stdinJson: {
					first_window_days: params?.all ? null : params?.first_window_days ?? params?.days ?? 7,
					since: params?.since ?? null,
					until: params?.until ?? null,
					conversations: params?.conversations ?? params?.channels ?? []
				},
				signal,
				onProgress: (data) => onProgress(asPullProgress(data))
			});
		},
		rpc: {
			openFda: async () => runHelperJson(["open-fda"], { timeoutMs: 1e4 }),
			saveConfig: async (ctx, params) => {
				const inv = buildSaveConfigInvocation(ctx.root, {
					data_dir: typeof params.data_dir === "string" ? params.data_dir : null,
					account: typeof params.account === "string" ? params.account : null,
					key_hex: typeof params.key_hex === "string" ? params.key_hex : null
				});
				return runHelperJson(inv.args, {
					stdinJson: inv.stdinJson,
					timeoutMs: 3e4
				});
			},
			clearKey: async (ctx, params) => {
				const args = [
					"clear-key",
					"--root",
					ctx.root
				];
				if (typeof params.account === "string" && params.account.trim()) args.push("--account", params.account.trim());
				return runHelperJson(args, { timeoutMs: 15e3 });
			},
			saveConversations: async (ctx, params) => {
				const convs = Array.isArray(params.conversations) ? params.conversations : [];
				return runHelperJson([
					"save-conversations",
					"--root",
					ctx.root
				], {
					stdinJson: convs,
					timeoutMs: 15e3
				});
			},
			captureKey: async (ctx, _params, hooks) => {
				return runHelperStream([
					"capture-key",
					"--root",
					ctx.root
				], {
					signal: hooks.signal,
					onChild: (child) => {
						captureChild = child;
					},
					onProgress: (data) => {
						hooks.emitEvent("wechat:key-progress", data);
						const msg = data?.stage ?? "正在抓取微信密钥…";
						hooks.onProgress({
							message: msg,
							inserted: 0,
							skipped: 0
						});
					}
				}).finally(() => {
					captureChild = null;
				});
			},
			cancelCaptureKey: async () => {
				if (captureChild) {
					try {
						captureChild.kill("SIGTERM");
					} catch {}
					captureChild = null;
				}
				return { ok: true };
			},
			search: async (ctx, params) => {
				const q = typeof params.query === "string" ? params.query : "";
				return runHelperJson([
					"search",
					"--root",
					ctx.root,
					"--query",
					q
				], { timeoutMs: 3e4 });
			},
			detectMe: async (ctx) => runHelperJson([
				"me",
				"--root",
				ctx.root
			], { timeoutMs: 15e3 }),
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
	ctx.effect(() => ctx.mirro.sources.register(createWeChatPlugin()), "mirro-source-wechat");
}
export { HELPER_NAME, SOURCE_TYPE, apply, asPullProgress, buildSaveConfigInvocation, createWeChatPlugin, inject, name, parseNdjsonLine, resolveHelperBin, runHelperJson, runHelperStream };
