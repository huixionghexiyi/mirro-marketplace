/**
 * @mirro-community/source-gmail (v0.4.0)
 * Zero-dependency Multi-Account Gmail IMAP collector for Mirro on DSH.
 *
 * Capabilities:
 *  - Multi-account management: bind multiple Gmail accounts (work, personal, etc.),
 *    each with isolated secret (`app_password_<accountId>`), cursor (`gmail:sync_state:<accountId>`),
 *    custom alias label, enable switch, and independent Gmail search query.
 *  - Zero JSON / Zero Google Cloud: connects directly to `imap.gmail.com:993` over TLS
 *    (auto-detecting local HTTP CONNECT / SOCKS5 proxy) using 16-char Google App Passwords,
 *    read-only `EXAMINE`, and `BODY.PEEK[...]` (never marks unread emails as read).
 *  - Attachment policy:
 *    - Small images (`<= max_image_mb`, default 2 MB) are saved to Mirro's SHA-256 media store.
 *    - File attachments (`download_files`, default true, `<= max_file_mb`, default 10 MB,
 *      with optional `file_types` filter) are fetched via `BODY.PEEK`, saved to Mirro's media
 *      store, and emitted via Mirro's generic `metadata.attachments` protocol.
 *    - Oversized or skipped attachments are NEVER downloaded on the wire during pull; instead,
 *      they include a generic `download_action` pointing to `rpc.downloadAttachment` so users
 *      can download them on demand from the Signal Stream or open the original Gmail link.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  GmailImapClient,
  decodeCharsetBuffer,
  decodeTransferEncoding,
  detectProxyUrl,
  normalizeAppPassword,
  parseRawHeaders,
} from './imap-client.js'

/** @typedef {import('../../sdk/mirro-sdk.d.ts').MirroCordisContext} MirroCordisContext */
/** @typedef {import('../../sdk/mirro-sdk.d.ts').MirroSourcePlugin} MirroSourcePlugin */

export const name = 'mirro-source-gmail'
export const inject = ['mirro']
export const SOURCE_ID = 'gmail'
export const PLUGIN_VERSION = '0.4.0'

const DEFAULT_QUERY = 'in:inbox -category:promotions -category:social'
const DEFAULT_MAX_MESSAGES = 50
const DEFAULT_MAX_IMAGE_MB = 2
const DEFAULT_MAX_FILE_MB = 10
const MAX_BODY_CHARS = 7000
const IMAP_META_BATCH = 20

const LABEL_NAMES = {
  INBOX: '收件箱',
  SENT: '已发送',
  IMPORTANT: '重要邮件',
  STARRED: '星标邮件',
  CATEGORY_PERSONAL: '主要',
  CATEGORY_UPDATES: '动态',
  CATEGORY_FORUMS: '论坛',
  CATEGORY_PROMOTIONS: '推广',
  CATEGORY_SOCIAL: '社交',
}

const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
  'image/heic': '.heic',
  'image/avif': '.avif',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'text/csv': '.csv',
  'text/plain': '.txt',
  'text/markdown': '.md',
}

const HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function locateUiDir() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'ui')
}

export function stripHtmlToText(html) {
  return String(html ?? '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/blockquote)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = Number.parseInt(dec, 10)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : ''
    })
    .replace(/&([a-zA-Z]+);/g, (m, k) => HTML_ENTITIES[k.toLowerCase()] ?? m)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function fileCategoryOf(filename, mimeType) {
  const ext = extname(String(filename || '')).replace(/^\./, '').toLowerCase()
  const mime = String(mimeType || '').toLowerCase()
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf'
  if (['doc', 'docx', 'rtf', 'txt', 'md', 'markdown', 'pages', 'ppt', 'pptx', 'key'].includes(ext)) return 'doc'
  if (['xls', 'xlsx', 'csv', 'tsv', 'numbers'].includes(ext)) return 'sheet'
  if (['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2'].includes(ext)) return 'archive'
  if (['json', 'yaml', 'yml', 'toml', 'xml', 'html', 'htm', 'js', 'ts', 'py', 'rs', 'go', 'java', 'sql', 'sh', 'log'].includes(ext)) return 'code'
  return 'other'
}

function isFileTypeAllowed(filename, mimeType, allowedTypes) {
  if (!Array.isArray(allowedTypes) || allowedTypes.length === 0 || allowedTypes.includes('all')) {
    return true
  }
  const cat = fileCategoryOf(filename, mimeType)
  return allowedTypes.includes(cat)
}

function parseFromHeader(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return { display: '未知发件人', email: '' }
  const m = /^(?:"?([^"<]+?)"?\s*)?<([^>]+)>$/.exec(s)
  if (m) {
    const email = (m[2] ?? '').trim()
    const display = (m[1] ?? '').trim() || email
    return { display, email }
  }
  return { display: s, email: s.includes('@') ? s : '' }
}

export function buildGmailWebUrl(messageOrThreadId, accountEmail = '') {
  return accountEmail
    ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(accountEmail)}#all/${encodeURIComponent(messageOrThreadId)}`
    : `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(messageOrThreadId)}`
}

function labelNameForEmail(parsed) {
  const priority = ['IMPORTANT', 'STARRED', 'INBOX', 'SENT', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS', 'CATEGORY_PERSONAL']
  for (const lb of priority) {
    if (parsed.labels.includes(lb)) return LABEL_NAMES[lb] || lb
  }
  const custom = parsed.labels.find(l => !l.startsWith('CATEGORY_') && l !== 'UNREAD')
  if (custom) return LABEL_NAMES[custom] || custom
  return '收件箱'
}

function channelForEmail(parsed, groupMode, account, totalAccounts) {
  const multi = totalAccounts > 1
  const prefix = multi ? (account.label || account.email.split('@')[0] || 'Gmail') : 'Gmail'
  if (groupMode === 'by_account') {
    return multi ? `Gmail · ${account.label || account.email}` : 'Gmail · 收件箱'
  }
  if (groupMode === 'by_sender') {
    const base = parsed.from.display || 'Gmail'
    return multi ? `${base} (${prefix})` : base
  }
  // 'by_account_label' or legacy 'by_label'
  return `${prefix} · ${labelNameForEmail(parsed)}`
}

function tagsForEmail(parsed, account, totalAccounts) {
  const tags = ['#邮件']
  if (totalAccounts > 1 && account.label) tags.push(`#${account.label}`)
  if (parsed.labels.includes('IMPORTANT')) tags.push('#重要')
  if (parsed.labels.includes('STARRED')) tags.push('#星标')
  return tags
}

function sanitizeFilename(name, mimeType, fallbackPrefix = 'file') {
  const base = String(name || fallbackPrefix).replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]/g, '_').slice(0, 80)
  if (extname(base)) return base
  return `${base}${MIME_EXT[String(mimeType || '').toLowerCase()] || '.bin'}`
}

function buildContentText(parsed, skippedImages, attachmentsMeta) {
  const lines = [
    `主题：${parsed.subject}`,
    `发件人：${parsed.fromRaw || parsed.from.display}`,
  ]
  if (parsed.toRaw) lines.push(`收件人：${parsed.toRaw}`)
  if (parsed.ccRaw) lines.push(`抄送：${parsed.ccRaw}`)
  lines.push(`原始邮件：${parsed.gmailUrl}`)
  lines.push('')
  lines.push(parsed.bodyText || '（无正文文本）')

  if (skippedImages.length > 0) {
    lines.push('')
    lines.push('---')
    lines.push('大图附件（超过图片阈值，未下载，请打开原始邮件查看）：')
    for (const img of skippedImages) {
      lines.push(`- [图片] ${img.filename} (${img.mimeType}, ${formatBytes(img.size)})`)
    }
  }

  if (attachmentsMeta.length > 0) {
    lines.push('')
    lines.push('---')
    lines.push('文件附件：')
    for (const f of attachmentsMeta) {
      const stateText =
        f.status === 'saved'
          ? '已下载到本地'
          : f.status === 'skipped_size'
            ? `超出 ${f.max_mb ?? DEFAULT_MAX_FILE_MB} MB 未自动下载`
            : '未自动下载'
      lines.push(`- [文件] ${f.name} (${f.mime}, ${formatBytes(f.size)} · ${stateText})`)
    }
  }

  return lines.join('\n')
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
        : 7
  return days > 0 ? Date.now() - days * 86_400_000 : null
}

function buildEffectiveQuery(baseQuery, params, prevState) {
  const cutoffMs = resolveCutoffMs(params)
  let effectiveAfterMs = cutoffMs
  if (!params?.all && !params?.since && !params?.days && prevState?.lastInternalDateMs) {
    const overlapMs = Number(prevState.lastInternalDateMs) - 3600_000
    if (effectiveAfterMs === null || overlapMs > effectiveAfterMs) {
      effectiveAfterMs = overlapMs
    }
  }

  const queryParts = [baseQuery]
  if (effectiveAfterMs !== null && effectiveAfterMs > 0) {
    queryParts.push(`after:${Math.floor(effectiveAfterMs / 1000)}`)
  }
  if (params?.until) {
    const untilMs = Date.parse(params.until)
    if (Number.isFinite(untilMs)) {
      queryParts.push(`before:${Math.ceil(untilMs / 1000)}`)
    }
  }
  return queryParts.filter(Boolean).join(' ')
}

function makeAccountId(email) {
  const slug = String(email || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 20)
  const hash = createHash('sha1').update(String(email || '').toLowerCase()).digest('hex').slice(0, 6)
  return `acc_${slug || 'gm'}_${hash}`
}

function secretKeyForAccount(accountId) {
  return accountId === 'default' ? 'app_password' : `app_password_${accountId}`
}

function cursorKeyForAccount(accountId) {
  return accountId === 'default' ? 'gmail:sync_state' : `gmail:sync_state:${accountId}`
}

/** Normalize legacy single-account config into multi-account array seamlessly. */
export function normalizeAccounts(cfg) {
  const defaultQuery = typeof cfg.query === 'string' && cfg.query.trim() ? cfg.query.trim() : DEFAULT_QUERY
  if (Array.isArray(cfg.accounts) && cfg.accounts.length > 0) {
    return cfg.accounts
      .filter(a => a && typeof a.email === 'string' && a.email.trim())
      .map(a => {
        const email = a.email.trim()
        const id = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : makeAccountId(email)
        return {
          id,
          label: typeof a.label === 'string' && a.label.trim() ? a.label.trim() : email.split('@')[0] || 'Gmail',
          email,
          enabled: a.enabled !== false,
          query: typeof a.query === 'string' && a.query.trim() ? a.query.trim() : defaultQuery,
        }
      })
  }
  const legacyEmail = typeof cfg.account_email === 'string' ? cfg.account_email.trim() : ''
  if (legacyEmail) {
    return [
      {
        id: 'default',
        label: legacyEmail.split('@')[0] || 'Gmail',
        email: legacyEmail,
        enabled: true,
        query: defaultQuery,
      },
    ]
  }
  return []
}

async function getAccountPassword(ctx, accountId) {
  const key = secretKeyForAccount(accountId)
  const val = await ctx.secrets.get(key)
  if (val) return val
  if (accountId !== 'default') {
    return await ctx.secrets.get(`app_password_${accountId}`)
  }
  return null
}

async function hasAccountPassword(ctx, accountId) {
  const key = secretKeyForAccount(accountId)
  if (await ctx.secrets.has(key)) return true
  if (accountId !== 'default') return false
  return false
}

function readPolicy(cfg) {
  const query = typeof cfg.query === 'string' && cfg.query.trim() ? cfg.query.trim() : DEFAULT_QUERY
  const maxMessages = Math.min(300, Math.max(5, Number(cfg.max_messages) || DEFAULT_MAX_MESSAGES))
  const maxImageMb = Math.min(10, Math.max(0.1, Number(cfg.max_image_mb) || DEFAULT_MAX_IMAGE_MB))
  const downloadFiles = cfg.download_files !== false
  const maxFileMb = Math.min(50, Math.max(1, Number(cfg.max_file_mb) || DEFAULT_MAX_FILE_MB))
  const fileTypes = Array.isArray(cfg.file_types) ? cfg.file_types.map(String) : []
  const groupMode = ['by_label', 'by_account_label', 'by_account', 'by_sender'].includes(cfg.group_mode)
    ? cfg.group_mode
    : 'by_account_label'
  const proxyUrl = typeof cfg.proxy_url === 'string' ? cfg.proxy_url.trim() : ''
  return { query, maxMessages, maxImageMb, downloadFiles, maxFileMb, fileTypes, groupMode, proxyUrl }
}

/** @returns {MirroSourcePlugin} */
export function createGmailPlugin(opts = {}) {
  const uiDir = opts.uiDir ?? locateUiDir()
  const imapConnect = opts.imapConnect ?? (connectOpts => GmailImapClient.connect(connectOpts))

  async function testImapConnection(accountEmail, appPassword, proxyUrl, signal) {
    const client = await imapConnect({ proxyUrl, signal })
    try {
      await client.authenticatePlain(accountEmail, appPassword, signal)
      const mailbox = await client.findAllMailMailbox(signal)
      const info = await client.examineMailbox(mailbox, signal)
      return { emailAddress: accountEmail, messagesTotal: info.exists, mailbox }
    } finally {
      await client.close()
    }
  }

  async function buildStatus(ctx, force = false) {
    const cfg = await ctx.config.pluginConfig()
    const policy = readPolicy(cfg)
    const detectedProxy = detectProxyUrl(policy.proxyUrl)
    const accounts = normalizeAccounts(cfg)

    const accountStatuses = []
    let readyCount = 0
    let firstError = ''
    let firstMessagesTotal = null

    for (const acc of accounts) {
      const hasPass = await hasAccountPassword(ctx, acc.id)
      const cursorRaw = await ctx.cursors.get(cursorKeyForAccount(acc.id)).catch(() => null)
      let lastSyncAt = null
      if (cursorRaw) {
        try { lastSyncAt = JSON.parse(cursorRaw).lastSyncAt ?? null } catch { /* ignore */ }
      }

      let state = hasPass ? 'ready' : 'not_configured'
      let message = hasPass ? `已连接 ${acc.email}` : '缺少 16 位应用专用密码'
      let messagesTotal = null

      if (hasPass && force && acc.enabled) {
        try {
          const pass = await getAccountPassword(ctx, acc.id)
          const live = await testImapConnection(acc.email, pass || '', policy.proxyUrl)
          messagesTotal = live.messagesTotal
          if (firstMessagesTotal === null) firstMessagesTotal = live.messagesTotal
          state = 'ready'
          message = `已连接 ${acc.email}（共 ${live.messagesTotal} 封邮件）`
        } catch (err) {
          state = 'error'
          message = err instanceof Error ? err.message : String(err)
          if (!firstError) firstError = `${acc.label}: ${message}`
        }
      }

      if (state === 'ready' && acc.enabled) readyCount += 1

      accountStatuses.push({
        id: acc.id,
        label: acc.label,
        email: acc.email,
        enabled: acc.enabled,
        query: acc.query,
        has_app_password: hasPass,
        state,
        message,
        messages_total: messagesTotal,
        last_sync_at: lastSyncAt,
      })
    }

    const primary = accountStatuses[0] || null
    let readiness
    if (accountStatuses.length === 0) {
      readiness = {
        state: 'not_configured',
        message: '添加 1 个或多个 Gmail 邮箱与 16 位应用专用密码即可连接（无需 JSON，永不过期）',
      }
    } else if (readyCount > 0) {
      readiness = {
        state: 'ready',
        message:
          accountStatuses.length === 1
            ? primary.message
            : `已连接 ${readyCount}/${accountStatuses.length} 个 Gmail 邮箱`,
      }
    } else if (firstError) {
      readiness = { state: 'error', message: firstError }
    } else {
      readiness = { state: 'not_configured', message: '请启用至少一个已配置的 Gmail 账号' }
    }

    return {
      source: SOURCE_ID,
      id: `${SOURCE_ID}/imap`,
      title: 'Gmail 邮箱',
      readiness,
      version: PLUGIN_VERSION,
      extra: {
        accounts: accountStatuses,
        // Legacy compatibility fields for existing consumers/tests
        has_app_password: Boolean(primary?.has_app_password),
        logged_in: readyCount > 0,
        account_email: primary?.email || '',
        messages_total: firstMessagesTotal ?? primary?.messages_total ?? null,
        last_sync_at: primary?.last_sync_at ?? null,
        query: policy.query,
        max_messages: policy.maxMessages,
        max_image_mb: policy.maxImageMb,
        download_files: policy.downloadFiles,
        max_file_mb: policy.maxFileMb,
        file_types: policy.fileTypes,
        group_mode: policy.groupMode,
        proxy_url: policy.proxyUrl,
        detected_proxy: detectedProxy,
      },
    }
  }

  async function pullSingleAccount(ctx, acc, totalAccounts, policy, params, signal, onProgress, report) {
    const appPassword = await getAccountPassword(ctx, acc.id)
    if (!appPassword) {
      report.errors.push(`${acc.label} (${acc.email}): 未配置应用专用密码`)
      return
    }

    const maxImageBytes = Math.round(policy.maxImageMb * 1024 * 1024)
    const maxFileBytes = Math.round(policy.maxFileMb * 1024 * 1024)
    const curKey = cursorKeyForAccount(acc.id)
    const prevRaw = await ctx.cursors.get(curKey).catch(() => null)
    let prevState = null
    if (prevRaw) {
      try { prevState = JSON.parse(prevRaw) } catch { /* ignore */ }
    }

    const query = buildEffectiveQuery(acc.query || policy.query, params, prevState)
    const stagingDir = join(ctx.dataDir, 'staging', `${acc.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    mkdirSync(stagingDir, { recursive: true })

    onProgress({
      conversation: acc.label || 'Gmail',
      message: `正在连接 ${acc.email}…`,
      inserted: report.inserted,
      skipped: report.skipped,
    })

    const client = await imapConnect({ proxyUrl: policy.proxyUrl, signal })
    const channelsSeen = new Set()

    try {
      await client.authenticatePlain(acc.email, appPassword, signal)
      const mailbox = await client.findAllMailMailbox(signal)
      await client.examineMailbox(mailbox, signal)

      onProgress({
        conversation: acc.label || 'Gmail',
        message: `正在检索 ${acc.label} 邮件列表…`,
        inserted: report.inserted,
        skipped: report.skipped,
      })

      const allUids = await client.searchGmRaw(query, signal)
      const candidateUids = allUids.slice(-policy.maxMessages).reverse()
      if (candidateUids.length === 0) {
        await ctx.cursors.set(curKey, JSON.stringify({
          email: acc.email,
          lastInternalDateMs: prevState?.lastInternalDateMs || Date.now(),
          lastSyncAt: new Date().toISOString(),
        }))
        return
      }

      const metas = []
      for (let i = 0; i < candidateUids.length; i += IMAP_META_BATCH) {
        if (signal?.aborted) {
          report.cancelled = true
          break
        }
        const chunk = candidateUids.slice(i, i + IMAP_META_BATCH)
        const batchMetas = await client.fetchMetadataBatch(chunk, signal)
        metas.push(...batchMetas)
      }

      const existingSet = new Set()
      if (typeof ctx.bridge?.existingExternalIds === 'function' && metas.length > 0) {
        try {
          const ids = metas.map(m => `gmail:${m.msgIdHex}`)
          const found = await ctx.bridge.existingExternalIds(SOURCE_ID, ids)
          for (const id of found) existingSet.add(id)
        } catch { /* fall back to ingest dedup */ }
      }

      let maxInternalDateMs = Number(prevState?.lastInternalDateMs) || 0
      const toFetch = []
      for (const m of metas) {
        if (m.internalMs > maxInternalDateMs) maxInternalDateMs = m.internalMs
        if (existingSet.has(`gmail:${m.msgIdHex}`)) {
          report.skipped += 1
          continue
        }
        toFetch.push(m)
      }
      toFetch.sort((a, b) => a.internalMs - b.internalMs)

      for (let i = 0; i < toFetch.length; i++) {
        if (signal?.aborted) {
          report.cancelled = true
          break
        }
        const meta = toFetch[i]
        const chosenTextParts = meta.structure.plainParts.length > 0
          ? meta.structure.plainParts.slice(0, 2)
          : meta.structure.htmlParts.slice(0, 2)

        const smallImages = []
        const skippedImagesMeta = []
        for (const img of meta.structure.images) {
          const estDecoded = img.encoding === 'BASE64' ? Math.floor(img.size * 0.75) : img.size
          if (estDecoded > maxImageBytes) {
            skippedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: estDecoded })
          } else {
            smallImages.push(img)
          }
        }

        const downloadableFiles = []
        const skippedFilesMeta = []
        const gmailUrl = buildGmailWebUrl(meta.threadIdHex || meta.msgIdHex, acc.email)

        for (const f of meta.structure.files) {
          const estDecoded = f.encoding === 'BASE64' ? Math.floor(f.size * 0.75) : f.size
          const baseAction = {
            source: SOURCE_ID,
            method: 'downloadAttachment',
            params: {
              account_id: acc.id,
              account_email: acc.email,
              msg_id_hex: meta.msgIdHex,
              section: f.section,
              encoding: f.encoding,
              filename: f.filename,
              mime_type: f.mimeType,
              size: estDecoded,
            },
          }
          if (!policy.downloadFiles) {
            skippedFilesMeta.push({
              name: f.filename,
              filename: f.filename,
              size: estDecoded,
              mime: f.mimeType,
              mimeType: f.mimeType,
              status: 'skipped_disabled',
              remote_url: gmailUrl,
              original_url: gmailUrl,
              download_action: baseAction,
            })
          } else if (!isFileTypeAllowed(f.filename, f.mimeType, policy.fileTypes)) {
            skippedFilesMeta.push({
              name: f.filename,
              filename: f.filename,
              size: estDecoded,
              mime: f.mimeType,
              mimeType: f.mimeType,
              status: 'skipped_type',
              remote_url: gmailUrl,
              original_url: gmailUrl,
              download_action: baseAction,
            })
          } else if (estDecoded > maxFileBytes) {
            skippedFilesMeta.push({
              name: f.filename,
              filename: f.filename,
              size: estDecoded,
              mime: f.mimeType,
              mimeType: f.mimeType,
              status: 'skipped_size',
              max_mb: policy.maxFileMb,
              remote_url: gmailUrl,
              original_url: gmailUrl,
              download_action: baseAction,
            })
          } else {
            downloadableFiles.push({ ...f, estDecoded, baseAction })
          }
        }

        const sections = [
          ...chosenTextParts.map(p => p.section),
          ...smallImages.map(p => p.section),
          ...downloadableFiles.map(p => p.section),
        ]

        let fetched
        try {
          fetched = await client.fetchMessageParts(meta.uid, sections, signal)
        } catch (err) {
          report.errors.push(`${acc.label} UID ${meta.uid}: ${err instanceof Error ? err.message : String(err)}`)
          continue
        }

        const headers = parseRawHeaders(fetched.headersBuf)
        const subject = headers.subject || '(无主题)'
        const fromRaw = headers.from || ''
        const toRaw = headers.to || ''
        const ccRaw = headers.cc || ''
        const from = parseFromHeader(fromRaw)

        const textChunks = []
        for (const tp of chosenTextParts) {
          const rawBuf = fetched.parts.get(tp.section)
          if (!rawBuf || rawBuf.length === 0) continue
          const decodedBytes = decodeTransferEncoding(rawBuf, tp.encoding)
          const str = decodeCharsetBuffer(decodedBytes, tp.charset)
          const cleaned = tp.mimeType === 'text/html' ? stripHtmlToText(str) : str.trim()
          if (cleaned) textChunks.push(cleaned)
        }
        let bodyText = textChunks.join('\n\n').trim()
        if (bodyText.length > MAX_BODY_CHARS) {
          bodyText = `${bodyText.slice(0, MAX_BODY_CHARS - 1)}…`
        }

        const downloadedMediaPaths = []
        const downloadedImagesMeta = []
        const attachmentsMeta = []
        const batchTempFiles = []

        for (let imgIdx = 0; imgIdx < smallImages.length; imgIdx++) {
          const img = smallImages[imgIdx]
          try {
            const rawBuf = fetched.parts.get(img.section)
            if (!rawBuf || rawBuf.length === 0) continue
            const bytes = decodeTransferEncoding(rawBuf, img.encoding)
            if (bytes.length === 0) continue
            if (bytes.length > maxImageBytes) {
              skippedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: bytes.length })
              continue
            }
            const safeName = `${meta.msgIdHex}-img${imgIdx}-${sanitizeFilename(img.filename, img.mimeType, 'image')}`
            const localPath = join(stagingDir, safeName)
            writeFileSync(localPath, bytes)
            downloadedMediaPaths.push(localPath)
            batchTempFiles.push(localPath)
            downloadedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: bytes.length })
            report.media_saved += 1
          } catch (err) {
            report.media_failed += 1
            skippedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: img.size })
            report.errors.push(`图片 ${img.filename} 解码失败: ${err instanceof Error ? err.message : String(err)}`)
          }
        }

        for (let fIdx = 0; fIdx < downloadableFiles.length; fIdx++) {
          const f = downloadableFiles[fIdx]
          try {
            const rawBuf = fetched.parts.get(f.section)
            if (!rawBuf || rawBuf.length === 0) {
              skippedFilesMeta.push({
                name: f.filename,
                filename: f.filename,
                size: f.estDecoded,
                mime: f.mimeType,
                mimeType: f.mimeType,
                status: 'remote_only',
                remote_url: gmailUrl,
                original_url: gmailUrl,
                download_action: f.baseAction,
              })
              continue
            }
            const bytes = decodeTransferEncoding(rawBuf, f.encoding)
            if (bytes.length === 0) continue
            if (bytes.length > maxFileBytes) {
              skippedFilesMeta.push({
                name: f.filename,
                filename: f.filename,
                size: bytes.length,
                mime: f.mimeType,
                mimeType: f.mimeType,
                status: 'skipped_size',
                max_mb: policy.maxFileMb,
                remote_url: gmailUrl,
                original_url: gmailUrl,
                download_action: f.baseAction,
              })
              continue
            }
            const hash = sha256Hex(bytes)
            const safeName = `${meta.msgIdHex}-f${fIdx}-${sanitizeFilename(f.filename, f.mimeType, 'attachment')}`
            const localPath = join(stagingDir, safeName)
            writeFileSync(localPath, bytes)
            downloadedMediaPaths.push(localPath)
            batchTempFiles.push(localPath)
            attachmentsMeta.push({
              name: f.filename,
              filename: f.filename,
              size: bytes.length,
              mime: f.mimeType,
              mimeType: f.mimeType,
              media_hash: hash,
              status: 'saved',
              remote_url: gmailUrl,
              original_url: gmailUrl,
            })
            report.media_saved += 1
          } catch (err) {
            report.media_failed += 1
            skippedFilesMeta.push({
              name: f.filename,
              filename: f.filename,
              size: f.estDecoded,
              mime: f.mimeType,
              mimeType: f.mimeType,
              status: 'remote_only',
              remote_url: gmailUrl,
              original_url: gmailUrl,
              download_action: f.baseAction,
            })
            report.errors.push(`附件 ${f.filename} 解码失败: ${err instanceof Error ? err.message : String(err)}`)
          }
        }

        const allAttachments = [...attachmentsMeta, ...skippedFilesMeta]
        const parsed = {
          id: meta.msgIdHex,
          threadId: meta.threadIdHex,
          subject,
          from,
          fromRaw,
          toRaw,
          ccRaw,
          occurredAt: new Date(meta.internalMs).toISOString(),
          internalMs: meta.internalMs,
          labels: meta.labels,
          gmailUrl,
          bodyText,
        }

        const channel = channelForEmail(parsed, policy.groupMode, acc, totalAccounts)
        channelsSeen.add(channel)

        const ingestRes = await ctx.ingest(
          [
            {
              external_id: `gmail:${parsed.id}`,
              source_type: SOURCE_ID,
              source_channel: channel,
              canonical_channel: `gmail:${acc.email}:${channel}`,
              account_uid: acc.email,
              sender: parsed.from.display,
              sender_id: parsed.from.email || undefined,
              content_text: buildContentText(parsed, skippedImagesMeta, allAttachments),
              media_paths: downloadedMediaPaths,
              tags: tagsForEmail(parsed, acc, totalAccounts),
              occurred_at: parsed.occurredAt,
              content_kind: 'email',
              metadata: JSON.stringify({
                account_id: acc.id,
                account_email: acc.email,
                account_label: acc.label,
                message_id: parsed.id,
                thread_id: parsed.threadId,
                gmail_url: parsed.gmailUrl,
                subject: parsed.subject,
                from: parsed.fromRaw,
                to: parsed.toRaw,
                cc: parsed.ccRaw || undefined,
                labels: parsed.labels,
                downloaded_images: downloadedImagesMeta,
                skipped_images: skippedImagesMeta,
                attachments: allAttachments,
                file_attachments: allAttachments,
              }),
            },
          ],
          { mode: 'append' },
        )
        report.inserted += ingestRes.inserted
        report.skipped += ingestRes.skipped
        report.redacted += ingestRes.redacted
        report.self_skipped += ingestRes.self_skipped

        for (const f of batchTempFiles) {
          try { rmSync(f, { force: true }) } catch { /* ignore */ }
        }

        if ((i + 1) % 3 === 0 || i + 1 === toFetch.length) {
          onProgress({
            conversation: acc.label || 'Gmail',
            message: `${acc.label}：已处理 ${i + 1}/${toFetch.length} 封邮件（新增 ${report.inserted}，附件 ${report.media_saved}）`,
            inserted: report.inserted,
            skipped: report.skipped,
          })
        }
      }

      report.conversations += channelsSeen.size
      if (!report.cancelled) {
        await ctx.cursors.set(curKey, JSON.stringify({
          email: acc.email,
          lastInternalDateMs: maxInternalDateMs || Date.now(),
          lastSyncAt: new Date().toISOString(),
        }))
      }
    } catch (err) {
      report.errors.push(`${acc.label} (${acc.email}): ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      try { await client.close() } catch { /* ignore */ }
      try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  return {
    id: SOURCE_ID,
    pkg: '@mirro-community/source-gmail',
    version: PLUGIN_VERSION,
    title: 'Gmail 邮箱',
    description: '多账号 Gmail 只读 IMAP 采集（免 JSON），自动保留邮件正文、小图与 ≤10 MB 文件附件，超大文件支持信号流内一键按需下载。',
    badge: 'GM',
    accentColor: '#EA4335',
    category: 'mail',
    defaultTag: '#邮件',
    capabilities: ['pull', 'time_range', 'media', 'detect_me'],
    ui: { mode: 'custom', uiDir, entry: 'index.html' },

    status: (ctx, stOpts) => buildStatus(ctx, Boolean(stOpts?.force)),

    detectMe: async ctx => {
      const cfg = await ctx.config.pluginConfig()
      const accounts = normalizeAccounts(cfg)
      return accounts[0]?.email || null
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
        errors: [],
      }

      if (signal?.aborted) {
        report.cancelled = true
        return report
      }

      const cfg = await ctx.config.pluginConfig()
      const policy = readPolicy(cfg)
      const accounts = normalizeAccounts(cfg)
      const enabledAccounts = accounts.filter(a => a.enabled)
      if (enabledAccounts.length === 0) {
        report.errors.push('请先在 Gmail 配置页添加并启用至少一个 Gmail 邮箱账号')
        return report
      }

      for (const acc of enabledAccounts) {
        if (signal?.aborted) {
          report.cancelled = true
          break
        }
        await pullSingleAccount(ctx, acc, enabledAccounts.length, policy, params, signal, onProgress, report)
      }
      return report
    },

    rpc: {
      /** Add or update a Gmail account (supports multi-account cleanly). */
      saveAccount: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const accounts = normalizeAccounts(cur)
        const email = typeof params.email === 'string' ? params.email.trim() : ''
        if (!email || !email.includes('@')) {
          throw new Error('请输入有效的 Gmail 邮箱地址（如 yourname@gmail.com）')
        }
        const existingIdx = params.id
          ? accounts.findIndex(a => a.id === params.id)
          : accounts.findIndex(a => a.email.toLowerCase() === email.toLowerCase())
        const id =
          existingIdx >= 0
            ? accounts[existingIdx].id
            : accounts.length === 0 && !cur.accounts
              ? 'default'
              : makeAccountId(email)
        const label =
          typeof params.label === 'string' && params.label.trim()
            ? params.label.trim()
            : existingIdx >= 0
              ? accounts[existingIdx].label
              : email.split('@')[0] || 'Gmail'
        const query =
          typeof params.query === 'string' && params.query.trim()
            ? params.query.trim()
            : existingIdx >= 0
              ? accounts[existingIdx].query
              : readPolicy(cur).query
        const enabled = params.enabled !== undefined ? Boolean(params.enabled) : existingIdx >= 0 ? accounts[existingIdx].enabled : true

        if (typeof params.app_password === 'string' && params.app_password.trim()) {
          const cleanPass = normalizeAppPassword(params.app_password)
          if (cleanPass.length < 8) {
            throw new Error('应用专用密码长度不足，请粘贴 Google 生成的 16 位应用专用密码')
          }
          await ctx.secrets.set(secretKeyForAccount(id), cleanPass)
        }

        const record = { id, label, email, enabled, query }
        if (existingIdx >= 0) accounts[existingIdx] = record
        else accounts.push(record)

        const next = { ...cur, accounts, account_email: accounts[0]?.email || '' }
        await ctx.config.savePluginConfig(next)
        if (accounts[0]?.email) await ctx.config.setMe(accounts[0].email)

        if (params.test_after_save) {
          const pass = await getAccountPassword(ctx, id)
          if (!pass) throw new Error('请输入 16 位应用专用密码后再测试连接')
          const policy = readPolicy(next)
          await testImapConnection(email, pass, policy.proxyUrl)
        }
        return buildStatus(ctx, Boolean(params.test_after_save))
      },

      toggleAccount: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const accounts = normalizeAccounts(cur)
        const target = accounts.find(a => a.id === params.id)
        if (!target) throw new Error('未找到指定 Gmail 账号')
        target.enabled = Boolean(params.enabled)
        await ctx.config.savePluginConfig({ ...cur, accounts })
        return buildStatus(ctx, false)
      },

      testAccount: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const policy = readPolicy(cur)
        const accounts = normalizeAccounts(cur)
        const target = params.id ? accounts.find(a => a.id === params.id) : accounts[0]
        if (!target) throw new Error('未找到 Gmail 账号')
        const pass = await getAccountPassword(ctx, target.id)
        if (!pass) throw new Error(`账号 ${target.email} 尚未保存应用专用密码`)
        const live = await testImapConnection(target.email, pass, policy.proxyUrl)
        return { ok: true, id: target.id, email: live.emailAddress, messages_total: live.messagesTotal }
      },

      removeAccount: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const accounts = normalizeAccounts(cur)
        const target = accounts.find(a => a.id === params.id)
        if (!target) return buildStatus(ctx, false)
        await ctx.secrets.unset(secretKeyForAccount(target.id))
        await ctx.cursors.delete(cursorKeyForAccount(target.id)).catch(() => {})
        const rest = accounts.filter(a => a.id !== target.id)
        await ctx.config.savePluginConfig({
          ...cur,
          accounts: rest,
          account_email: rest[0]?.email || '',
        })
        return buildStatus(ctx, false)
      },

      savePolicy: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const next = { ...cur }
        if (typeof params.query === 'string') next.query = params.query.trim() || DEFAULT_QUERY
        if (params.max_messages !== undefined) {
          const n = Number(params.max_messages)
          if (Number.isFinite(n)) next.max_messages = Math.min(300, Math.max(5, Math.round(n)))
        }
        if (params.max_image_mb !== undefined) {
          const n = Number(params.max_image_mb)
          if (Number.isFinite(n)) next.max_image_mb = Math.min(10, Math.max(0.1, Number(n.toFixed(1))))
        }
        if (typeof params.download_files === 'boolean') next.download_files = params.download_files
        if (params.max_file_mb !== undefined) {
          const n = Number(params.max_file_mb)
          if (Number.isFinite(n)) next.max_file_mb = Math.min(50, Math.max(1, Math.round(n)))
        }
        if (Array.isArray(params.file_types)) {
          next.file_types = params.file_types.map(String).filter(Boolean)
        }
        if (['by_label', 'by_account_label', 'by_account', 'by_sender'].includes(params.group_mode)) {
          next.group_mode = params.group_mode
        }
        if (typeof params.proxy_url === 'string') next.proxy_url = params.proxy_url.trim()
        await ctx.config.savePluginConfig(next)
        return buildStatus(ctx, false)
      },

      /** On-demand download for oversized or previously skipped Gmail attachments (called by generic AttachmentCardList). */
      downloadAttachment: async (ctx, params, hooks) => {
        const eventId = typeof params.event_id === 'string' ? params.event_id.trim() : ''
        const section = typeof params.section === 'string' ? params.section.trim() : ''
        const msgIdHex = typeof params.msg_id_hex === 'string' ? params.msg_id_hex.trim() : ''
        const encoding = typeof params.encoding === 'string' ? params.encoding.trim() : 'BASE64'
        const filename = typeof params.filename === 'string' && params.filename.trim() ? params.filename.trim() : 'attachment'
        const mimeType = typeof params.mime_type === 'string' ? params.mime_type : 'application/octet-stream'
        if (!eventId || !section || !msgIdHex) {
          throw new Error('缺少下载参数（event_id / section / msg_id_hex）')
        }

        const cur = await ctx.config.pluginConfig()
        const policy = readPolicy(cur)
        const accounts = normalizeAccounts(cur)
        const acc =
          accounts.find(a => a.id === params.account_id) ||
          accounts.find(a => params.account_email && a.email.toLowerCase() === String(params.account_email).toLowerCase()) ||
          accounts[0]
        if (!acc) throw new Error('未找到对应的 Gmail 账号')
        const pass = await getAccountPassword(ctx, acc.id)
        if (!pass) throw new Error(`账号 ${acc.email} 缺少应用专用密码`)

        const stagingDir = join(ctx.dataDir, 'staging', `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
        mkdirSync(stagingDir, { recursive: true })
        const client = await imapConnect({ proxyUrl: policy.proxyUrl, signal: hooks?.signal })
        try {
          await client.authenticatePlain(acc.email, pass, hooks?.signal)
          const mailbox = await client.findAllMailMailbox(hooks?.signal)
          await client.examineMailbox(mailbox, hooks?.signal)
          const decMsgId = BigInt(`0x${msgIdHex}`).toString(10)
          const res = await client.command(`UID SEARCH X-GM-MSGID ${decMsgId}`, { signal: hooks?.signal })
          let uid = 0
          for (const frame of res.untagged) {
            const m = /^\*\s+SEARCH\s+(.+)$/i.exec(frame.line)
            if (m) {
              const nums = m[1].trim().split(/\s+/).map(Number).filter(n => Number.isInteger(n) && n > 0)
              if (nums[0]) {
                uid = nums[0]
                break
              }
            }
          }
          if (!uid) throw new Error('在 Gmail 邮箱中未找到原邮件，可能已被永久删除')

          const fetched = await client.fetchMessageParts(uid, [section], hooks?.signal)
          const rawBuf = fetched.parts.get(section)
          if (!rawBuf || rawBuf.length === 0) throw new Error('未能拉取该附件正文数据')
          const bytes = decodeTransferEncoding(rawBuf, encoding)
          const hash = sha256Hex(bytes)
          const localPath = join(stagingDir, sanitizeFilename(filename, mimeType, 'attachment'))
          writeFileSync(localPath, bytes)

          let nextMetaStr
          if (typeof ctx.bridge?.getEventsByIds === 'function') {
            const evs = await ctx.bridge.getEventsByIds([eventId])
            const ev = evs?.[0]
            if (ev?.metadata) {
              try {
                const parsedMeta = JSON.parse(ev.metadata)
                const patchArr = arr =>
                  Array.isArray(arr)
                    ? arr.map(a => {
                        const match =
                          (a?.download_action?.params?.section === section && a?.name === filename) ||
                          a?.name === filename ||
                          a?.filename === filename
                        if (!match) return a
                        const copy = { ...a, status: 'saved', media_hash: hash, size: bytes.length }
                        delete copy.download_action
                        return copy
                      })
                    : arr
                if (Array.isArray(parsedMeta.attachments)) parsedMeta.attachments = patchArr(parsedMeta.attachments)
                if (Array.isArray(parsedMeta.file_attachments)) parsedMeta.file_attachments = patchArr(parsedMeta.file_attachments)
                nextMetaStr = JSON.stringify(parsedMeta)
              } catch { /* ignore */ }
            }
          }

          if (typeof ctx.appendEventMedia === 'function') {
            await ctx.appendEventMedia(eventId, [localPath], nextMetaStr)
          } else {
            await ctx.saveMedia({ local_path: localPath, filename, mime_type: mimeType })
          }
          return { ok: true, hash, size: bytes.length, filename }
        } finally {
          try { await client.close() } catch { /* ignore */ }
          try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
        }
      },

      // Legacy single-account RPCs preserved for backward compatibility
      saveSettings: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const policyPatch = {}
        for (const k of ['query', 'max_messages', 'max_image_mb', 'download_files', 'max_file_mb', 'file_types', 'group_mode', 'proxy_url']) {
          if (params[k] !== undefined) policyPatch[k] = params[k]
        }
        if (Object.keys(policyPatch).length > 0) {
          await ctx.config.savePluginConfig({ ...cur, ...policyPatch })
        }
        if (typeof params.account_email === 'string' && params.account_email.trim()) {
          return await createGmailPlugin(opts).rpc.saveAccount(ctx, {
            id: 'default',
            email: params.account_email.trim(),
            app_password: params.app_password,
            query: params.query,
            test_after_save: params.test_after_save,
          })
        }
        return buildStatus(ctx, Boolean(params.test_after_save))
      },

      testConnection: async ctx => buildStatus(ctx, true),

      logout: async ctx => {
        const cur = await ctx.config.pluginConfig()
        const accounts = normalizeAccounts(cur)
        for (const acc of accounts) {
          await ctx.secrets.unset(secretKeyForAccount(acc.id))
        }
        await ctx.secrets.unset('app_password')
        await ctx.config.savePluginConfig({ ...cur, accounts: [], account_email: '' })
        return buildStatus(ctx, false)
      },

      resetCursor: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const accounts = normalizeAccounts(cur)
        if (params?.id) {
          await ctx.cursors.delete(cursorKeyForAccount(String(params.id)))
          return { ok: true, message: '已重置该 Gmail 账号的增量同步游标' }
        }
        for (const acc of accounts) {
          await ctx.cursors.delete(cursorKeyForAccount(acc.id)).catch(() => {})
        }
        await ctx.cursors.delete('gmail:sync_state').catch(() => {})
        return { ok: true, message: '已重置全部 Gmail 账号的增量同步游标' }
      },
    },
  }
}

/** @param {MirroCordisContext} ctx */
export function apply(ctx) {
  ctx.effect(() => ctx.mirro.sources.register(createGmailPlugin()), name)
}
