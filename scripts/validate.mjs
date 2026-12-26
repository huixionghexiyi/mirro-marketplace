#!/usr/bin/env node
/**
 * Zero-dependency Mirro Marketplace Validator.
 * Mirrors Mirro DSH runtime & security redlines:
 *  - `mirro-marketplace.json` v1 contract & uniqueness
 *  - Source plugins & sub-plugins (`package.json`, `cordis.patch.yml`, ESM exports, forbidden deps/scripts)
 *  - Declarative JSONL/JSON agent specs
 *  - AI Analysis Rule `.md` packs (4-layer structure + physical zero-bash / no-direct-cards-write redline)
 *  - SHA-256 integrity checks & orphan detection
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST_PATH = join(ROOT, 'mirro-marketplace.json')

const VALID_CATEGORIES = new Set(['im', 'agent', 'mail', 'feed', 'docs', 'dev', 'custom'])
const VALID_CAPABILITIES = new Set([
  'pull',
  'watch',
  'webhook',
  'manual_import',
  'conversations',
  'detect_me',
  'media',
  'time_range',
  'reconcile_names',
])
const VALID_DESTS = new Set(['triage', 'daily', 'vault'])
const RESERVED_CORE_TASKS = new Set(['triage', 'daily', 'reflect'])
const RESERVED_CODE_PROVIDERS = new Set(['claude', 'codex', 'gemini', 'cursor', 'opencode', 'antigravity'])

const FORBIDDEN_TOOLS = new Set([
  'bash',
  'shell',
  'exec',
  'pwsh',
  'write_file',
  'edit_file',
  'apply_patch',
  'run_code',
  'fs_write',
  'delete_file',
])

const MIRRO_TOOL_GROUPS = {
  search_events: ['mirro_search', 'mirro_events_by_ids', 'mirro_conversations_list'],
  read_card_index: [
    'mirro_todos_list',
    'mirro_cards_list',
    'mirro_cards_stale',
    'mirro_prefs_list',
    'mirro_silent_list',
    'mirro_daily_get',
    'mirro_daily_list',
  ],
  propose_todo: ['mirro_todo_add', 'mirro_todo_merge', 'mirro_silent_log', 'mirro_prefs_add'],
  read_pull_stats: ['mirro_sources_stats', 'mirro_conversations_list', 'mirro_daily_list'],
  draft_daily_review: ['mirro_daily_save'],
  autonomous_pull: ['mirro_pull_more'],
  autonomous_enqueue: ['mirro_enqueue_task'],
  self_optimize: ['mirro_dsh_sessions', 'mirro_task_prompt_update'],
}

const MIRRO_ALLOWED_TOOL_IDS = new Set(Object.values(MIRRO_TOOL_GROUPS).flat())
const FORBIDDEN_PLUGIN_DEPS = new Set(['@mirro/dsh-core', '@mirro/sdk'])
const FORBIDDEN_LIFECYCLE_SCRIPTS = new Set(['preinstall', 'install', 'postinstall', 'prepare'])

const errors = []
const warnings = []

function error(scope, msg) {
  errors.push(`[ERROR] (${scope}) ${msg}`)
}
function warn(scope, msg) {
  warnings.push(`[WARN]  (${scope}) ${msg}`)
}

function sha256File(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex')
}

function unquote(val) {
  const s = val.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1)
  }
  return s
}

function parseYamlFrontmatter(rawYaml) {
  const meta = {}
  const lines = rawYaml.replace(/\r\n/g, '\n').split('\n')
  let activeListKey = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (trimmed.startsWith('- ') && activeListKey) {
      const list = Array.isArray(meta[activeListKey]) ? meta[activeListKey] : []
      list.push(unquote(trimmed.slice(2)))
      meta[activeListKey] = list
      continue
    }
    activeListKey = null
    const colonIdx = trimmed.indexOf(':')
    if (colonIdx <= 0) continue
    const key = trimmed.slice(0, colonIdx).trim()
    const rawVal = trimmed.slice(colonIdx + 1).trim()
    if (!key) continue
    if (rawVal === '') {
      meta[key] = []
      activeListKey = key
      continue
    }
    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const inner = rawVal.slice(1, -1).trim()
      meta[key] = inner ? inner.split(',').map(unquote).filter(Boolean) : []
      continue
    }
    if (rawVal === 'true') meta[key] = true
    else if (rawVal === 'false') meta[key] = false
    else if (/^-?\d+(\.\d+)?$/.test(rawVal)) meta[key] = Number(rawVal)
    else meta[key] = unquote(rawVal)
  }
  return meta
}

function parseSections(body) {
  const sections = {}
  const parts = body.replace(/\r\n/g, '\n').split(/^##\s+/m)
  for (const part of parts) {
    const nl = part.indexOf('\n')
    if (nl < 0) continue
    const heading = part.slice(0, nl).trim().toLowerCase()
    if (!['sys', 'pref', 'rules', 'proto'].includes(heading)) continue
    const content = part.slice(nl + 1).trim()
    if (content) sections[heading] = content
  }
  return sections
}

function parseTaskMarkdown(raw) {
  const normalized = raw.replace(/\r\n/g, '\n').trim()
  const match = /^---\s*\n([\s\S]*?)\n---\s*(?:\n([\s\S]*))?$/.exec(normalized)
  if (!match) return { ok: false, errors: ['缺少 YAML Frontmatter（需以 --- 包裹）'], warnings: [], meta: {}, sections: {} }
  const meta = parseYamlFrontmatter(match[1] ?? '')
  const body = match[2] ?? ''
  const sections = parseSections(body)
  const errs = []
  const warns = []

  const id = typeof meta.id === 'string' ? meta.id.trim() : ''
  const name = typeof meta.name === 'string' ? meta.name.trim() : ''
  const origin = typeof meta.origin === 'string' ? meta.origin.trim() : 'community'
  if (!id || !/^[a-z0-9-]+$/.test(id)) errs.push('id 必填，且仅允许小写字母、数字与短横线')
  if (RESERVED_CORE_TASKS.has(id) && origin !== 'official') {
    errs.push(`id "${id}" 为 Mirro 核心官方任务保留 ID，社区规则不可占用`)
  }
  if (!name) errs.push('name 必填')
  if (!sections.sys) errs.push('缺少必填段落：## sys')
  if (!sections.rules) errs.push('缺少必填段落：## rules')
  if (!sections.proto) errs.push('缺少必填段落：## proto')
  if (!sections.pref) warns.push('建议包含 ## pref 段落并引用 {{preference_rules}}')

  const rawTools = Array.isArray(meta.tools) ? meta.tools.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean) : []
  if (rawTools.length === 0) errs.push('tools 必填，且至少声明一个允许的工具组或 mirro_* 工具')
  for (const t of rawTools) {
    const lower = t.toLowerCase()
    if (FORBIDDEN_TOOLS.has(lower)) {
      errs.push(`触发物理安全红线：禁止声明危险工具 "${t}"（零 Bash · 禁直写 cards/*.md）`)
    } else if (!MIRRO_TOOL_GROUPS[t] && !MIRRO_ALLOWED_TOOL_IDS.has(t)) {
      errs.push(`未识别的工具权限 "${t}"，仅支持官方工具组 (${Object.keys(MIRRO_TOOL_GROUPS).join(', ')}) 或 mirro_* 白名单工具`)
    }
  }

  if (!body.includes('{{events}}') && !/\{\{events\.[a-zA-Z0-9_-]+\}\}/.test(body) && id !== 'reflect' && id !== 'self-evolve') {
    warns.push('未检测到 {{events}} 或 {{events.<sourceId>}} 占位符')
  }
  if (!body.includes('{{preference_rules}}')) {
    warns.push('未检测到 {{preference_rules}} 占位符')
  }

  return { ok: errs.length === 0, errors: errs, warnings: warns, meta, sections }
}

function scanJsSafety(dir, scope) {
  const walk = cur => {
    for (const name of readdirSync(cur)) {
      if (name === 'node_modules' || name.startsWith('.')) continue
      const full = join(cur, name)
      const st = statSync(full)
      if (st.isDirectory()) walk(full)
      else if (/\.(m?js|cjs|ts|html)$/.test(name)) {
        const text = readFileSync(full, 'utf8')
        if (/zsh\s+-ilc/.test(text)) {
          error(scope, `${name} 违反 Mirro 红线：禁止使用交互式 "zsh -ilc"（请用文件系统探测或非交互 "zsh -lc"）`)
        }
        if (/(?:sk-[a-zA-Z0-9]{24,}|ghp_[a-zA-Z0-9]{20,}|gho_[a-zA-Z0-9]{20,})/.test(text)) {
          error(scope, `${name} 疑似包含硬编码密钥，请移除并改用 ctx.secrets`)
        }
      }
    }
  }
  walk(dir)
}

async function validatePluginDir(entry, expectedKind, scope) {
  if (entry.delivery?.type !== 'git-path') return
  const relPath = entry.delivery.path
  if (relPath.includes('..') || relPath.startsWith('/')) {
    error(scope, `非法 delivery.path: ${relPath}`)
    return
  }
  const absDir = join(ROOT, relPath)
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    error(scope, `插件目录不存在: ${relPath}`)
    return
  }

  const pkgPath = join(absDir, 'package.json')
  if (!existsSync(pkgPath)) {
    error(scope, `缺少 package.json: ${relPath}/package.json`)
    return
  }

  let pkg
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  } catch (e) {
    error(scope, `package.json 解析失败: ${e.message}`)
    return
  }

  if (pkg.name !== entry.pkg) error(scope, `package.json name (${pkg.name}) 与清单 pkg (${entry.pkg}) 不一致`)
  if (pkg.version !== entry.version) error(scope, `package.json version (${pkg.version}) 与清单 version (${entry.version}) 不一致`)
  if (pkg.type !== 'module') error(scope, `package.json 必须声明 "type": "module"`)

  // Forbidden deps check
  for (const field of ['dependencies', 'peerDependencies']) {
    const map = pkg[field] && typeof pkg[field] === 'object' ? pkg[field] : {}
    for (const [dep, range] of Object.entries(map)) {
      if (FORBIDDEN_PLUGIN_DEPS.has(dep)) {
        error(scope, `禁止将内部包 "${dep}" 写入 ${field}（外部安装会 404！请仅用 import type 或零依赖实现）`)
      }
      if (typeof range === 'string' && range.startsWith('workspace:')) {
        error(scope, `${field}.${dep} 残留了 "${range}"，外部安装无法解析`)
      }
    }
  }

  if (!pkg.peerDependencies?.['@deepseek-ai/cordis']) {
    error(scope, `peerDependencies 必须声明 "@deepseek-ai/cordis": "^4.0.1 || ^4.1.0 || ^4.2.0"`)
  }

  // Zero-install-build rule: no lifecycle install scripts
  if (pkg.scripts && typeof pkg.scripts === 'object') {
    for (const s of Object.keys(pkg.scripts)) {
      if (FORBIDDEN_LIFECYCLE_SCRIPTS.has(s)) {
        error(scope, `禁止在插件 package.json 中包含安装期脚本 "${s}"，请直接提交预构建的 ESM 入口文件`)
      }
    }
  }

  // DSH bundle & cordis.patch.yml
  const patchRel = pkg.dsh?.bundle?.patch
  if (!patchRel || typeof patchRel !== 'string') {
    error(scope, `package.json 缺少 dsh.bundle.patch 字段（如 "./cordis.patch.yml"）`)
  } else {
    const patchAbs = resolve(absDir, patchRel)
    if (!patchAbs.startsWith(absDir) || !existsSync(patchAbs)) {
      error(scope, `cordis patch 文件不存在或路径越界: ${patchRel}`)
    } else {
      const patchText = readFileSync(patchAbs, 'utf8')
      if (!patchText.includes(pkg.name)) {
        error(scope, `${patchRel} 未引用包名 "${pkg.name}"`)
      }
    }
  }

  if (!pkg.exports?.['./cordis.patch.yml']) {
    error(scope, `package.json exports 必须导出 "./cordis.patch.yml"`)
  }
  if (!pkg.exports?.['./package.json']) {
    error(scope, `package.json exports 必须导出 "./package.json"`)
  }

  // Mirro metadata sync check
  const m = pkg.mirro
  if (!m || typeof m !== 'object') {
    error(scope, `package.json 缺少 mirro 元数据块`)
  } else {
    if (m.pluginKind !== expectedKind) {
      error(scope, `package.json mirro.pluginKind (${m.pluginKind}) 应为 "${expectedKind}"`)
    }
    if (expectedKind === 'source' && m.sourceId !== entry.id) {
      error(scope, `package.json mirro.sourceId (${m.sourceId}) 与清单 id (${entry.id}) 不一致`)
    }
    if (expectedKind === 'source-subplugin') {
      if (m.hostSource !== entry.hostSource) error(scope, `mirro.hostSource 与清单不一致`)
      if (m.providerId !== entry.providerId) error(scope, `mirro.providerId 与清单不一致`)
    }
    if (m.ui?.mode === 'custom') {
      const uiEntry = m.ui.entry || './ui/index.html'
      if (uiEntry.includes('..')) {
        error(scope, `mirro.ui.entry 包含非法路径穿越: ${uiEntry}`)
      } else {
        const uiAbs = resolve(absDir, uiEntry)
        if (!existsSync(uiAbs)) {
          error(scope, `custom UI 入口文件不存在: ${uiEntry}`)
        } else {
          const html = readFileSync(uiAbs, 'utf8')
          if (!html.includes('/mirro/plugin-ui-sdk.js')) {
            warn(scope, `${uiEntry} 未检测到 <script src="/mirro/plugin-ui-sdk.js">`)
          }
        }
      }
    }
  }

  // Entry ESM load check
  const mainRel = pkg.main || './lib/index.js'
  const mainAbs = resolve(absDir, mainRel)
  if (!existsSync(mainAbs)) {
    error(scope, `入口文件不存在: ${mainRel}`)
  } else {
    try {
      const mod = await import(pathToFileURL(mainAbs).href)
      if (typeof mod.name !== 'string' || !mod.name.trim()) {
        error(scope, `${mainRel} 必须导出非空字符串 "name"`)
      }
      if (!Array.isArray(mod.inject) || !mod.inject.includes('mirro')) {
        error(scope, `${mainRel} 必须导出包含 "mirro" 的 "inject" 数组`)
      }
      if (typeof mod.apply !== 'function') {
        error(scope, `${mainRel} 必须导出 "apply(ctx)" 函数`)
      }
    } catch (e) {
      error(scope, `无法动态加载 ESM 入口 ${mainRel}: ${e.message}`)
    }
  }

  scanJsSafety(absDir, scope)
}

async function main() {
  if (!existsSync(MANIFEST_PATH)) {
    console.error('❌ 根目录缺少 mirro-marketplace.json')
    process.exit(1)
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
  } catch (e) {
    console.error(`❌ mirro-marketplace.json JSON 解析失败: ${e.message}`)
    process.exit(1)
  }

  if (manifest.schema !== 'mirro.marketplace/v1') {
    error('manifest', `顶层 schema 必须为 "mirro.marketplace/v1"，当前为 ${JSON.stringify(manifest.schema)}`)
  }
  for (const k of ['id', 'name', 'description']) {
    if (typeof manifest[k] !== 'string' || !manifest[k].trim()) {
      error('manifest', `缺少必填字符串字段: ${k}`)
    }
  }
  for (const k of ['sources', 'subplugins', 'declarative', 'tasks']) {
    if (!Array.isArray(manifest[k])) {
      error('manifest', `字段 "${k}" 必须为数组`)
    }
  }

  const seenSourceIds = new Set()
  const seenPkgs = new Set()
  const registeredPaths = new Set()

  // 1. Validate sources
  for (const s of manifest.sources ?? []) {
    const scope = `source:${s.id ?? '?'}`
    if (!s.id || !/^[a-z][a-z0-9_-]{1,47}$/.test(s.id)) error(scope, `非法 source id: ${s.id}`)
    if (seenSourceIds.has(s.id)) error(scope, `重复的 source id: ${s.id}`)
    seenSourceIds.add(s.id)
    if (seenPkgs.has(s.pkg)) error(scope, `重复的 pkg: ${s.pkg}`)
    seenPkgs.add(s.pkg)
    if (!VALID_CATEGORIES.has(s.category)) error(scope, `非法 category: ${s.category}`)
    if (!Array.isArray(s.capabilities) || s.capabilities.length === 0) error(scope, 'capabilities 不能为空')
    else {
      for (const cap of s.capabilities) {
        if (!VALID_CAPABILITIES.has(cap)) error(scope, `未识别 capability: ${cap}`)
      }
    }
    if (s.delivery?.type === 'git-path') registeredPaths.add(s.delivery.path)
    await validatePluginDir(s, 'source', scope)
  }

  // 2. Validate subplugins
  const seenSubIds = new Set()
  for (const sp of manifest.subplugins ?? []) {
    const scope = `subplugin:${sp.hostSource ?? '?'}:${sp.providerId ?? '?'}`
    const key = `${sp.hostSource}:${sp.providerId}`
    if (seenSubIds.has(key)) error(scope, `重复的二级子插件: ${key}`)
    seenSubIds.add(key)
    if (seenPkgs.has(sp.pkg)) error(scope, `重复的 pkg: ${sp.pkg}`)
    seenPkgs.add(sp.pkg)
    if (sp.delivery?.type === 'git-path') registeredPaths.add(sp.delivery.path)
    await validatePluginDir(sp, 'source-subplugin', scope)
  }

  // 3. Validate declarative adapters
  const seenDeclIds = new Set()
  for (const d of manifest.declarative ?? []) {
    const scope = `declarative:${d.id ?? '?'}`
    if (seenDeclIds.has(d.id)) error(scope, `重复的 declarative id: ${d.id}`)
    seenDeclIds.add(d.id)
    if (RESERVED_CODE_PROVIDERS.has(d.id)) {
      error(scope, `declarative id "${d.id}" 与官方代码子插件重名`)
    }
    if (d.delivery?.type === 'file') {
      registeredPaths.add(d.delivery.path)
      const abs = join(ROOT, d.delivery.path)
      if (!existsSync(abs)) {
        error(scope, `文件不存在: ${d.delivery.path}`)
        continue
      }
      if (d.delivery.sha256) {
        const actual = sha256File(abs)
        if (actual !== d.delivery.sha256) {
          error(scope, `sha256 不匹配（清单: ${d.delivery.sha256.slice(0, 12)}…, 实际: ${actual.slice(0, 12)}…），请运行 npm run build-index`)
        }
      }
      try {
        const spec = JSON.parse(readFileSync(abs, 'utf8'))
        for (const req of ['id', 'title', 'format', 'root_dir', 'role_path', 'content_path']) {
          if (typeof spec[req] !== 'string' || !spec[req].trim()) {
            error(scope, `${d.delivery.path} 缺少必填字段 "${req}"`)
          }
        }
        if (spec.id !== d.id) error(scope, `JSON 内 id (${spec.id}) 与清单 id (${d.id}) 不一致`)
        if (!['jsonl', 'json'].includes(spec.format)) error(scope, `format 必须为 "jsonl" 或 "json"`)
      } catch (e) {
        error(scope, `${d.delivery.path} JSON 解析失败: ${e.message}`)
      }
    }
  }

  // 4. Validate tasks (.md analysis rules)
  const seenTaskIds = new Set()
  for (const t of manifest.tasks ?? []) {
    const scope = `task:${t.id ?? '?'}`
    if (!t.id || !/^[a-z0-9-]+$/.test(t.id)) error(scope, `非法 task id: ${t.id}`)
    if (seenTaskIds.has(t.id)) error(scope, `重复的 task id: ${t.id}`)
    seenTaskIds.add(t.id)
    if (!VALID_DESTS.has(t.dest)) error(scope, `非法 dest: ${t.dest}（仅允许 triage | daily | vault）`)

    if (t.delivery?.type === 'file') {
      registeredPaths.add(t.delivery.path)
      const abs = join(ROOT, t.delivery.path)
      if (!existsSync(abs)) {
        error(scope, `规则文件不存在: ${t.delivery.path}`)
        continue
      }
      if (t.delivery.sha256) {
        const actual = sha256File(abs)
        if (actual !== t.delivery.sha256) {
          error(scope, `sha256 不匹配，请运行 npm run build-index 刷新`)
        }
      }
      const raw = readFileSync(abs, 'utf8')
      const res = parseTaskMarkdown(raw)
      for (const e of res.errors) error(scope, e)
      for (const w of res.warnings) warn(scope, w)
      if (res.meta.id && res.meta.id !== t.id) error(scope, `Frontmatter id (${res.meta.id}) 与清单 (${t.id}) 不一致`)
      if (res.meta.version && String(res.meta.version) !== t.version) {
        error(scope, `Frontmatter version (${res.meta.version}) 与清单 (${t.version}) 不一致`)
      }
      if (res.meta.dest && res.meta.dest !== t.dest) {
        error(scope, `Frontmatter dest (${res.meta.dest}) 与清单 (${t.dest}) 不一致`)
      }
    }
  }

  // 5. Orphan check (ensure contributors didn't forget to register in mirro-marketplace.json)
  const checkOrphanDirs = parentRel => {
    const abs = join(ROOT, parentRel)
    if (!existsSync(abs)) return
    for (const name of readdirSync(abs)) {
      if (name.startsWith('.')) continue
      const full = join(abs, name)
      if (statSync(full).isDirectory() && existsSync(join(full, 'package.json'))) {
        const rel = `${parentRel}/${name}`
        if (!registeredPaths.has(rel)) {
          error('orphan', `发现未注册的插件目录 "${rel}"，请将其添加到 mirro-marketplace.json`)
        }
      }
    }
  }
  checkOrphanDirs('sources')
  const subRoot = join(ROOT, 'subplugins')
  if (existsSync(subRoot)) {
    for (const host of readdirSync(subRoot)) {
      const hAbs = join(subRoot, host)
      if (statSync(hAbs).isDirectory()) checkOrphanDirs(`subplugins/${host}`)
    }
  }
  const tasksDir = join(ROOT, 'tasks')
  if (existsSync(tasksDir)) {
    for (const f of readdirSync(tasksDir)) {
      if (f.endsWith('.md') && f.toLowerCase() !== 'readme.md') {
        const rel = `tasks/${f}`
        if (!registeredPaths.has(rel)) {
          error('orphan', `发现未注册的分析规则 "${rel}"，请将其添加到 mirro-marketplace.json`)
        }
      }
    }
  }
  const declDir = join(ROOT, 'declarative', 'agent_session')
  if (existsSync(declDir)) {
    for (const f of readdirSync(declDir)) {
      if (f.endsWith('.json')) {
        const rel = `declarative/agent_session/${f}`
        if (!registeredPaths.has(rel)) {
          error('orphan', `发现未注册的声明式适配器 "${rel}"，请将其添加到 mirro-marketplace.json`)
        }
      }
    }
  }

  // Output summary
  console.log(
    `Mirro Marketplace Validator: ${(manifest.sources ?? []).length} sources, ` +
      `${(manifest.subplugins ?? []).length} subplugins, ` +
      `${(manifest.declarative ?? []).length} declarative, ` +
      `${(manifest.tasks ?? []).length} tasks`,
  )
  for (const w of warnings) console.warn(w)
  for (const e of errors) console.error(e)

  if (errors.length > 0) {
    console.error(`\n❌ 校验失败：发现 ${errors.length} 个错误，${warnings.length} 个警告。`)
    process.exit(1)
  }
  console.log(`\n✅ 校验通过（0 个错误，${warnings.length} 个警告）。`)
}

main().catch(err => {
  console.error('❌ 校验器异常:', err)
  process.exit(1)
})
