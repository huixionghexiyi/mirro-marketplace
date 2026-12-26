/**
 * @mirro-community/source-local-markdown
 * Zero-dependency incremental collector for local Markdown folders & Obsidian vaults.
 * Uses `upsert` ingest mode so edits to an existing note update cleanly in place.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join, relative, resolve } from 'node:path'

/** @typedef {import('../../sdk/mirro-sdk.d.ts').MirroCordisContext} MirroCordisContext */
/** @typedef {import('../../sdk/mirro-sdk.d.ts').MirroSourcePlugin} MirroSourcePlugin */
/** @typedef {import('../../sdk/mirro-sdk.d.ts').IngestEventInput} IngestEventInput */

export const name = 'mirro-source-local-markdown'
export const inject = ['mirro']
export const SOURCE_ID = 'local_markdown'

const MAX_CONTENT_CHARS = 8000
const MAX_FILE_BYTES = 512 * 1024
const DEFAULT_EXCLUDES = ['.git', '.obsidian', '.trash', 'node_modules', '.DS_Store']

export function expandTilde(raw) {
  const s = String(raw ?? '').trim()
  if (s === '~') return homedir()
  if (s.startsWith('~/') || s.startsWith('~\\')) return join(homedir(), s.slice(2))
  return s
}

export function parseDirs(raw) {
  const lines = String(raw ?? '').split(/\r?\n/)
  const out = []
  const seen = new Set()
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const abs = resolve(expandTilde(trimmed))
    if (!seen.has(abs)) {
      seen.add(abs)
      out.push(abs)
    }
  }
  return out
}

function parseExcludes(raw) {
  const base = new Set(DEFAULT_EXCLUDES)
  for (const part of String(raw ?? '').split(/[,\n]/)) {
    const t = part.trim()
    if (t) base.add(t)
  }
  return base
}

/**
 * Extract title, inline/frontmatter tags, and clean body from Markdown text.
 */
export function parseMarkdownNote(rawText, fallbackTitle) {
  const text = String(rawText ?? '').replace(/\r\n/g, '\n')
  let title = fallbackTitle
  let body = text
  const tags = new Set()

  const fmMatch = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  if (fmMatch) {
    const fm = fmMatch[1] ?? ''
    body = (fmMatch[2] ?? '').trim()
    const titleLine = /^title:\s*(.+)$/m.exec(fm)
    if (titleLine?.[1]) {
      title = titleLine[1].trim().replace(/^["']|["']$/g, '')
    }
    const inlineTags = /^tags:\s*\[([^\]]+)\]/m.exec(fm)
    if (inlineTags?.[1]) {
      for (const t of inlineTags[1].split(',')) {
        const clean = t.trim().replace(/^["'#]+|["']+$/g, '')
        if (clean) tags.add(`#${clean}`)
      }
    }
  } else {
    const h1 = /^#\s+(.+)$/m.exec(body)
    if (h1?.[1]) title = h1[1].trim()
  }

  // Extract up to 5 inline #tags from note body (ignoring markdown headings)
  const tagRe = /(?:^|[\s(])#([\p{L}\p{N}_/-]{1,32})/gu
  let m
  while ((m = tagRe.exec(body)) !== null && tags.size < 6) {
    const t = m[1]
    if (t && !/^\d+$/.test(t)) tags.add(`#${t}`)
  }

  return { title, body: body.trim(), tags: [...tags] }
}

function collectMarkdownFiles(rootDir, excludeSet, mirroRoot, maxFiles) {
  const out = []
  const canonMirro = mirroRoot ? resolve(mirroRoot) : ''

  const walk = (dir, depth) => {
    if (depth > 10 || out.length >= maxFiles) return
    const absDir = resolve(dir)
    if (canonMirro && (absDir === canonMirro || absDir.startsWith(`${canonMirro}/`))) {
      return // Never ingest Mirro's own ~/mirro-memory folder to prevent self-loop
    }
    let entries
    try {
      entries = readdirSync(absDir)
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= maxFiles) break
      if (excludeSet.has(entry) || entry.startsWith('.')) continue
      const full = join(absDir, entry)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        walk(full, depth + 1)
      } else if (st.isFile() && extname(entry).toLowerCase() === '.md' && st.size <= MAX_FILE_BYTES) {
        out.push({ full, size: st.size, mtimeMs: Math.trunc(st.mtimeMs) })
      }
    }
  }

  walk(rootDir, 0)
  out.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return out
}

function sha24(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}

function resolveCutoffMs(params) {
  if (params?.all) return null
  if (params?.since) {
    const ms = Date.parse(params.since)
    if (Number.isFinite(ms)) return ms
  }
  const days =
    typeof params?.first_window_days === 'number'
      ? params.first_window_days
      : typeof params?.days === 'number'
        ? params.days
        : 14
  return days > 0 ? Date.now() - days * 86_400_000 : null
}

/** @returns {MirroSourcePlugin} */
export function createLocalMarkdownPlugin() {
  return {
    id: SOURCE_ID,
    pkg: '@mirro-community/source-local-markdown',
    version: '0.1.0',
    title: '本地 Markdown / Obsidian',
    description: '只读增量同步本地 Markdown / Obsidian 笔记目录，自动排除 ~/mirro-memory 防自引用循环。',
    badge: 'MD',
    accentColor: '#5856D6',
    category: 'docs',
    defaultTag: '#笔记',
    capabilities: ['pull', 'time_range'],
    ui: { mode: 'schema' },
    configSchema: [
      {
        key: 'directories',
        label: '笔记目录（每行一个，支持 ~ 路径）',
        type: 'textarea',
        required: true,
        placeholder: '~/Documents/ObsidianVault\n~/Notes/work',
        description: '支持同时监控多个本地 Markdown 文件夹，自动跳过 .git / .obsidian / ~/mirro-memory。',
      },
      {
        key: 'exclude_dirs',
        label: '额外忽略目录名（逗号分隔）',
        type: 'string',
        default: 'templates,attachments,archive',
        placeholder: 'templates,attachments',
      },
      {
        key: 'max_files',
        label: '单次最多扫描文件数',
        type: 'number',
        default: 200,
      },
    ],
    actions: [
      { id: 'scan_preview', label: '扫描目录统计', variant: 'primary' },
      { id: 'reset_cursors', label: '重置增量游标', variant: 'danger' },
    ],

    async status(ctx) {
      const cfg = await ctx.config.pluginConfig()
      const dirs = parseDirs(cfg.directories)
      if (dirs.length === 0) {
        return {
          source: SOURCE_ID,
          id: `${SOURCE_ID}/default`,
          title: '本地 Markdown / Obsidian',
          readiness: { state: 'not_configured', message: '请填写至少一个本地 Markdown 文件夹路径' },
          version: '0.1.0',
        }
      }
      const existing = dirs.filter(d => existsSync(d))
      if (existing.length === 0) {
        return {
          source: SOURCE_ID,
          id: `${SOURCE_ID}/default`,
          title: '本地 Markdown / Obsidian',
          readiness: { state: 'error', message: `配置的目录均不存在：${dirs.join(', ')}` },
          version: '0.1.0',
        }
      }
      return {
        source: SOURCE_ID,
        id: `${SOURCE_ID}/default`,
        title: '本地 Markdown / Obsidian',
        readiness: { state: 'ready', message: `已就绪（${existing.length}/${dirs.length} 个目录可读）` },
        version: '0.1.0',
        extra: { directories: existing },
      }
    },

    async pull(ctx, params, signalOrHooks) {
      const isHooks = Boolean(signalOrHooks && typeof signalOrHooks === 'object' && 'onProgress' in signalOrHooks)
      const signal = isHooks ? signalOrHooks.signal : signalOrHooks
      const onProgress = isHooks ? signalOrHooks.onProgress : () => {}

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
        errors: [],
      }

      const cfg = await ctx.config.pluginConfig()
      const dirs = parseDirs(cfg.directories).filter(d => existsSync(d))
      if (dirs.length === 0) {
        report.errors.push('未找到可读的本地 Markdown 目录')
        return report
      }

      const excludeSet = parseExcludes(cfg.exclude_dirs)
      const maxFiles = Math.min(2000, Math.max(10, Number(cfg.max_files) || 200))
      const cutoffMs = resolveCutoffMs(params)

      for (const rootDir of dirs) {
        if (signal?.aborted) {
          report.cancelled = true
          break
        }
        const vaultName = basename(rootDir) || 'notes'
        const files = collectMarkdownFiles(rootDir, excludeSet, ctx.root, maxFiles)
        report.conversations += 1

        /** @type {IngestEventInput[]} */
        const batch = []
        /** @type {Array<[string, string]>} */
        const cursorUpdates = []

        for (const f of files) {
          if (signal?.aborted) {
            report.cancelled = true
            break
          }
          report.files_scanned += 1
          if (cutoffMs !== null && f.mtimeMs < cutoffMs) {
            report.skipped += 1
            continue
          }

          const fileHash = sha24(f.full)
          const ckey = `file:${fileHash}`
          const prevRaw = await ctx.cursors.get(ckey)
          const sig = `${f.size}:${f.mtimeMs}`
          if (prevRaw === sig) {
            report.skipped += 1
            continue
          }

          try {
            const raw = readFileSync(f.full, 'utf8')
            const rel = relative(rootDir, f.full).replace(/\\/g, '/')
            const stem = basename(f.full, '.md')
            const parsed = parseMarkdownNote(raw, stem)
            if (!parsed.body) {
              report.skipped += 1
              continue
            }

            const folderRel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
            const channel = folderRel ? `${vaultName}/${folderRel}` : vaultName
            const contentText = parsed.body.length > MAX_CONTENT_CHARS
              ? `${parsed.body.slice(0, MAX_CONTENT_CHARS - 1)}…`
              : parsed.body

            batch.push({
              external_id: `md:${fileHash}`,
              source_type: SOURCE_ID,
              source_channel: channel,
              canonical_channel: `${rootDir}/${folderRel}`,
              sender: 'local-note',
              content_text: `# ${parsed.title}\n\n${contentText}`,
              tags: parsed.tags.length > 0 ? ['#笔记', ...parsed.tags] : ['#笔记'],
              occurred_at: new Date(f.mtimeMs).toISOString(),
              content_kind: 'document',
              metadata: JSON.stringify({
                title: parsed.title,
                rel_path: rel,
                vault: vaultName,
              }),
            })
            cursorUpdates.push([ckey, sig])
          } catch (err) {
            report.errors.push(`${basename(f.full)}: ${err instanceof Error ? err.message : String(err)}`)
          }
        }

        if (batch.length > 0) {
          const res = await ctx.ingest(batch, { mode: 'upsert' })
          report.inserted += res.inserted
          report.updated += res.updated ?? 0
          report.skipped += res.skipped
          report.redacted += res.redacted
          report.self_skipped += res.self_skipped
          for (const [k, v] of cursorUpdates) {
            await ctx.cursors.set(k, v)
          }
        }

        onProgress({
          conversation: vaultName,
          message: `已扫描 ${vaultName}（${files.length} 个文件，同步 ${batch.length} 篇）`,
          inserted: report.inserted,
          skipped: report.skipped,
        })
      }

      return report
    },

    async invokeAction(ctx, actionId) {
      if (actionId === 'reset_cursors') {
        const all = await ctx.cursors.list()
        let count = 0
        for (const key of Object.keys(all)) {
          await ctx.cursors.delete(key)
          count += 1
        }
        return { message: `已清空 ${count} 个笔记文件游标`, refreshStatus: true }
      }
      if (actionId === 'scan_preview') {
        const cfg = await ctx.config.pluginConfig()
        const dirs = parseDirs(cfg.directories).filter(d => existsSync(d))
        if (dirs.length === 0) throw new Error('未找到可读目录，请先保存有效目录路径')
        const excludeSet = parseExcludes(cfg.exclude_dirs)
        let total = 0
        for (const d of dirs) {
          total += collectMarkdownFiles(d, excludeSet, ctx.root, 2000).length
        }
        return { message: `扫描到 ${dirs.length} 个目录，共 ${total} 篇 Markdown 笔记`, refreshStatus: true }
      }
      throw new Error(`未知操作：${actionId}`)
    },
  }
}

/** @param {MirroCordisContext} ctx */
export function apply(ctx) {
  ctx.effect(() => ctx.mirro.sources.register(createLocalMarkdownPlugin()), name)
}
