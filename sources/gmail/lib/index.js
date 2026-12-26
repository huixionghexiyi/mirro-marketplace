/**
 * @mirro-community/source-gmail (v0.3.0)
 * Zero-dependency Gmail IMAP collector for Mirro on DSH.
 *
 * Authentication:
 *  - Zero JSON / Zero Google Cloud: connects directly to `imap.gmail.com:993` over TLS
 *    (auto-detecting local HTTP CONNECT / SOCKS5 proxy) using a 16-character Google App Password,
 *    read-only `EXAMINE`, `BODY.PEEK[...]`, and Gmail native `X-GM-RAW` / `X-GM-MSGID` /
 *    `X-GM-THRID` / `X-GM-LABELS` + `BODYSTRUCTURE`.
 *
 * Storage policy (by design):
 *  - Text: Subject, sender/recipients, original Gmail web URL, and cleaned plain-text body.
 *  - Images (`image/*`): Only small images (`<= max_image_mb`, default 2 MB) are fetched and
 *    saved into Mirro's SHA-256 deduplicated media store via `media_paths`. Oversized images are
 *    NOT downloaded and instead referenced with filename, size, and the original Gmail URL.
 *  - Non-image file attachments (PDF, Office, ZIP, audio/video, etc.): NEVER downloaded locally;
 *    only metadata (filename, MIME type, size) and the original Gmail web link are retained.
 */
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
export const PLUGIN_VERSION = '0.3.0'

const DEFAULT_QUERY = 'in:inbox -category:promotions -category:social'
const DEFAULT_MAX_MESSAGES = 50
const DEFAULT_MAX_IMAGE_MB = 2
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

function channelForEmail(parsed, groupMode) {
  if (groupMode === 'by_sender') {
    return parsed.from.display || 'Gmail'
  }
  const priority = ['IMPORTANT', 'STARRED', 'INBOX', 'SENT', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS', 'CATEGORY_PERSONAL']
  for (const lb of priority) {
    if (parsed.labels.includes(lb)) return `Gmail · ${LABEL_NAMES[lb] || lb}`
  }
  const custom = parsed.labels.find(l => !l.startsWith('CATEGORY_') && l !== 'UNREAD')
  if (custom) return `Gmail · ${LABEL_NAMES[custom] || custom}`
  return 'Gmail · 收件箱'
}

function tagsForEmail(parsed) {
  const tags = ['#邮件']
  if (parsed.labels.includes('IMPORTANT')) tags.push('#重要')
  if (parsed.labels.includes('STARRED')) tags.push('#星标')
  return tags
}

function sanitizeFilename(name, mimeType) {
  const base = String(name || 'image').replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]/g, '_').slice(0, 64)
  if (extname(base)) return base
  return `${base}${MIME_EXT[mimeType] || '.png'}`
}

function buildContentText(parsed, skippedImages, fileAttachments) {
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
    lines.push('大图附件（超过本地下载阈值，未下载，请打开原始邮件查看）：')
    for (const img of skippedImages) {
      lines.push(`- [图片] ${img.filename} (${img.mimeType}, ${formatBytes(img.size)})`)
    }
  }

  if (fileAttachments.length > 0) {
    lines.push('')
    lines.push('---')
    lines.push(`文件附件（未下载到本地，请前往原始邮件按需下载：${parsed.gmailUrl}）：`)
    for (const f of fileAttachments) {
      lines.push(`- [文件] ${f.filename} (${f.mimeType}, ${formatBytes(f.size)})`)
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
    const hasAppPassword = await ctx.secrets.has('app_password')
    const accountEmail = typeof cfg.account_email === 'string' ? cfg.account_email.trim() : ''
    const query = typeof cfg.query === 'string' && cfg.query.trim() ? cfg.query.trim() : DEFAULT_QUERY
    const maxMessages = Math.min(300, Math.max(5, Number(cfg.max_messages) || DEFAULT_MAX_MESSAGES))
    const maxImageMb = Math.min(10, Math.max(0.1, Number(cfg.max_image_mb) || DEFAULT_MAX_IMAGE_MB))
    const groupMode = cfg.group_mode === 'by_sender' ? 'by_sender' : 'by_label'
    const proxyUrl = typeof cfg.proxy_url === 'string' ? cfg.proxy_url.trim() : ''
    const detectedProxy = detectProxyUrl(proxyUrl)
    const loggedIn = Boolean(accountEmail && hasAppPassword)

    let readiness
    let liveProfile = null
    if (!loggedIn) {
      readiness = {
        state: 'not_configured',
        message: '输入 Gmail 邮箱与 16 位应用专用密码即可连接（无需 JSON，永不过期）',
      }
    } else if (force) {
      try {
        const appPassword = await ctx.secrets.get('app_password')
        liveProfile = await testImapConnection(accountEmail, appPassword || '', proxyUrl)
        readiness = {
          state: 'ready',
          message: `已连接 ${accountEmail}（共 ${liveProfile.messagesTotal} 封邮件）`,
        }
      } catch (err) {
        readiness = { state: 'error', message: err instanceof Error ? err.message : String(err) }
      }
    } else {
      readiness = { state: 'ready', message: `已连接 ${accountEmail}` }
    }

    const syncCursorRaw = await ctx.cursors.get('gmail:sync_state').catch(() => null)
    let lastSyncAt = null
    if (syncCursorRaw) {
      try { lastSyncAt = JSON.parse(syncCursorRaw).lastSyncAt ?? null } catch { /* ignore */ }
    }

    return {
      source: SOURCE_ID,
      id: `${SOURCE_ID}/imap`,
      title: 'Gmail 邮箱',
      readiness,
      version: PLUGIN_VERSION,
      extra: {
        has_app_password: hasAppPassword,
        logged_in: loggedIn,
        account_email: liveProfile?.emailAddress || accountEmail || '',
        messages_total: liveProfile?.messagesTotal ?? null,
        query,
        max_messages: maxMessages,
        max_image_mb: maxImageMb,
        group_mode: groupMode,
        proxy_url: proxyUrl,
        detected_proxy: detectedProxy,
        last_sync_at: lastSyncAt,
      },
    }
  }

  return {
    id: SOURCE_ID,
    pkg: '@mirro-community/source-gmail',
    version: PLUGIN_VERSION,
    title: 'Gmail 邮箱',
    description: '免 JSON / 免 Google Cloud：通过 16 位应用专用密码只读直连 Gmail IMAP，增量保留邮件正文与小图附件，大图和非图片文件仅留原始链接。',
    badge: 'GM',
    accentColor: '#EA4335',
    category: 'mail',
    defaultTag: '#邮件',
    capabilities: ['pull', 'time_range', 'media', 'detect_me'],
    ui: { mode: 'custom', uiDir, entry: 'index.html' },

    status: (ctx, stOpts) => buildStatus(ctx, Boolean(stOpts?.force)),

    detectMe: async ctx => {
      const cfg = await ctx.config.pluginConfig()
      return typeof cfg.account_email === 'string' && cfg.account_email.trim() ? cfg.account_email.trim() : null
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
      const accountEmail = typeof cfg.account_email === 'string' ? cfg.account_email.trim() : ''
      const appPassword = await ctx.secrets.get('app_password')
      if (!accountEmail || !appPassword) {
        report.errors.push('请先在 Gmail 配置页填写邮箱地址与 16 位应用专用密码')
        return report
      }

      const proxyUrl = typeof cfg.proxy_url === 'string' ? cfg.proxy_url.trim() : ''
      const baseQuery = typeof cfg.query === 'string' && cfg.query.trim() ? cfg.query.trim() : DEFAULT_QUERY
      const maxMessages = Math.min(300, Math.max(5, Number(cfg.max_messages) || DEFAULT_MAX_MESSAGES))
      const maxImageMb = Math.min(10, Math.max(0.1, Number(cfg.max_image_mb) || DEFAULT_MAX_IMAGE_MB))
      const maxImageBytes = Math.round(maxImageMb * 1024 * 1024)
      const groupMode = cfg.group_mode === 'by_sender' ? 'by_sender' : 'by_label'

      let prevState = null
      const cursorRaw = await ctx.cursors.get('gmail:sync_state')
      if (cursorRaw) {
        try { prevState = JSON.parse(cursorRaw) } catch { prevState = null }
      }

      const q = buildEffectiveQuery(baseQuery, params, prevState)
      onProgress({ conversation: 'Gmail', message: `正在连接 Gmail (${accountEmail})…`, inserted: 0, skipped: 0 })

      let client
      try {
        client = await imapConnect({ proxyUrl, signal })
        await client.authenticatePlain(accountEmail, appPassword, signal)
        const mailbox = await client.findAllMailMailbox(signal)
        await client.examineMailbox(mailbox, signal)
      } catch (err) {
        try { await client?.close() } catch { /* ignore */ }
        report.errors.push(err instanceof Error ? err.message : String(err))
        return report
      }

      const stagingDir = join(ctx.dataDir, 'staging', `imap-${Date.now().toString(36)}`)
      mkdirSync(stagingDir, { recursive: true })
      const channelsSeen = new Set()
      let maxInternalDateMs = Number(prevState?.lastInternalDateMs) || 0

      try {
        onProgress({ conversation: 'Gmail', message: `正在检索邮件 (${q})…`, inserted: 0, skipped: 0 })
        const allUids = await client.searchGmRaw(q, signal)
        if (allUids.length === 0) {
          await ctx.cursors.set('gmail:sync_state', JSON.stringify({
            email: accountEmail,
            lastInternalDateMs: prevState?.lastInternalDateMs ?? Date.now(),
            lastSyncAt: new Date().toISOString(),
          }))
          return report
        }

        const targetUids = allUids.slice(-maxMessages).reverse()

        // 1. Fetch lightweight metadata + BODYSTRUCTURE in batches (zero attachment bytes downloaded)
        const metaList = []
        for (let i = 0; i < targetUids.length; i += IMAP_META_BATCH) {
          if (signal?.aborted) { report.cancelled = true; break }
          const slice = targetUids.slice(i, i + IMAP_META_BATCH)
          const batchMeta = await client.fetchMetadataBatch(slice, signal)
          metaList.push(...batchMeta)
        }

        metaList.sort((a, b) => b.internalMs - a.internalMs)

        // 2. Skip already-ingested messages before downloading any body or image
        const candidateExtIds = metaList.map(m => `gmail:${m.msgIdHex}`)
        let existingSet = new Set()
        if (typeof ctx.bridge?.existingExternalIds === 'function') {
          try {
            const hits = await ctx.bridge.existingExternalIds(SOURCE_ID, candidateExtIds)
            if (Array.isArray(hits)) existingSet = new Set(hits)
          } catch {
            existingSet = new Set()
          }
        }

        const toFetch = metaList.filter(m => !existingSet.has(`gmail:${m.msgIdHex}`))
        report.skipped += metaList.length - toFetch.length

        if (toFetch.length === 0) {
          onProgress({ conversation: 'Gmail', message: '暂无新增邮件', inserted: 0, skipped: report.skipped })
          await ctx.cursors.set('gmail:sync_state', JSON.stringify({
            email: accountEmail,
            lastInternalDateMs: prevState?.lastInternalDateMs ?? Date.now(),
            lastSyncAt: new Date().toISOString(),
          }))
          return report
        }

        // 3. Fetch ONLY headers + text part + small images (<= maxImageBytes); NEVER fetch large images or files
        for (let i = 0; i < toFetch.length; i++) {
          if (signal?.aborted) { report.cancelled = true; break }
          const meta = toFetch[i]
          if (meta.internalMs > maxInternalDateMs) maxInternalDateMs = meta.internalMs

          const chosenTextParts = meta.structure.plainParts.length > 0
            ? meta.structure.plainParts.slice(0, 2)
            : meta.structure.htmlParts.slice(0, 2)

          const smallImages = []
          const skippedImagesMeta = []
          for (let imgIdx = 0; imgIdx < meta.structure.images.length; imgIdx++) {
            const img = meta.structure.images[imgIdx]
            const fname = img.filename || `image-${imgIdx + 1}${MIME_EXT[img.mimeType] || '.png'}`
            if (img.size > maxImageBytes) {
              skippedImagesMeta.push({ filename: fname, mimeType: img.mimeType, size: img.size })
            } else {
              smallImages.push({ ...img, filename: fname })
            }
          }

          const sections = [
            ...chosenTextParts.map(p => p.section),
            ...smallImages.map(img => img.section),
          ]

          let fetched
          try {
            fetched = await client.fetchMessageParts(meta.uid, sections, signal)
          } catch (err) {
            report.errors.push(`邮件 UID ${meta.uid}: ${err instanceof Error ? err.message : String(err)}`)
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

          const downloadedImagePaths = []
          const downloadedImagesMeta = []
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
              const safeName = `${meta.msgIdHex}-${imgIdx}-${sanitizeFilename(img.filename, img.mimeType)}`
              const localPath = join(stagingDir, safeName)
              writeFileSync(localPath, bytes)
              downloadedImagePaths.push(localPath)
              batchTempFiles.push(localPath)
              downloadedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: bytes.length })
              report.media_saved += 1
            } catch (err) {
              report.media_failed += 1
              skippedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: img.size })
              report.errors.push(`图片 ${img.filename} 解码失败: ${err instanceof Error ? err.message : String(err)}`)
            }
          }

          const gmailUrl = buildGmailWebUrl(meta.threadIdHex || meta.msgIdHex, accountEmail)
          const fileMeta = meta.structure.files.map(f => ({
            filename: f.filename,
            mimeType: f.mimeType,
            size: f.size,
            original_url: gmailUrl,
          }))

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

          const channel = channelForEmail(parsed, groupMode)
          channelsSeen.add(channel)

          const ingestRes = await ctx.ingest(
            [
              {
                external_id: `gmail:${parsed.id}`,
                source_type: SOURCE_ID,
                source_channel: channel,
                canonical_channel: `gmail:${accountEmail}:${channel}`,
                sender: parsed.from.display,
                sender_id: parsed.from.email || undefined,
                content_text: buildContentText(parsed, skippedImagesMeta, fileMeta),
                media_paths: downloadedImagePaths,
                tags: tagsForEmail(parsed),
                occurred_at: parsed.occurredAt,
                content_kind: 'email',
                metadata: JSON.stringify({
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
                  file_attachments: fileMeta,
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
              conversation: 'Gmail',
              message: `已处理 ${i + 1}/${toFetch.length} 封邮件（新增 ${report.inserted}，图片 ${report.media_saved}）`,
              inserted: report.inserted,
              skipped: report.skipped,
            })
          }
        }

        report.conversations = channelsSeen.size
        if (!report.cancelled) {
          await ctx.cursors.set('gmail:sync_state', JSON.stringify({
            email: accountEmail,
            lastInternalDateMs: maxInternalDateMs || Date.now(),
            lastSyncAt: new Date().toISOString(),
          }))
        }
        return report
      } catch (err) {
        report.errors.push(err instanceof Error ? err.message : String(err))
        return report
      } finally {
        try { await client.close() } catch { /* ignore */ }
        try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    },

    rpc: {
      saveSettings: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const next = { ...cur }

        if (typeof params.account_email === 'string') {
          const cleanEmail = params.account_email.trim()
          if (cleanEmail && !cleanEmail.includes('@')) {
            throw new Error('请输入有效的 Gmail 邮箱地址（如 yourname@gmail.com）')
          }
          next.account_email = cleanEmail
        }
        if (typeof params.app_password === 'string' && params.app_password.trim()) {
          const cleanPass = normalizeAppPassword(params.app_password)
          if (cleanPass.length < 8) {
            throw new Error('应用专用密码长度不足，请粘贴 Google 生成的 16 位应用专用密码')
          }
          await ctx.secrets.set('app_password', cleanPass)
        }
        if (typeof params.query === 'string') {
          next.query = params.query.trim() || DEFAULT_QUERY
        }
        if (params.max_messages !== undefined) {
          const n = Number(params.max_messages)
          if (Number.isFinite(n)) next.max_messages = Math.min(300, Math.max(5, Math.round(n)))
        }
        if (params.max_image_mb !== undefined) {
          const n = Number(params.max_image_mb)
          if (Number.isFinite(n)) next.max_image_mb = Math.min(10, Math.max(0.1, Number(n.toFixed(1))))
        }
        if (params.group_mode === 'by_label' || params.group_mode === 'by_sender') {
          next.group_mode = params.group_mode
        }
        if (typeof params.proxy_url === 'string') {
          next.proxy_url = params.proxy_url.trim()
        }

        await ctx.config.savePluginConfig(next)
        if (next.account_email) {
          await ctx.config.setMe(next.account_email)
        }
        return buildStatus(ctx, Boolean(params.test_after_save))
      },

      testConnection: async ctx => buildStatus(ctx, true),

      logout: async ctx => {
        await ctx.secrets.unset('app_password')
        const cur = await ctx.config.pluginConfig()
        await ctx.config.savePluginConfig({ ...cur, account_email: '' })
        return buildStatus(ctx, false)
      },

      resetCursor: async ctx => {
        await ctx.cursors.delete('gmail:sync_state')
        return { ok: true, message: '已重置 Gmail 增量同步游标' }
      },
    },
  }
}

/** @param {MirroCordisContext} ctx */
export function apply(ctx) {
  ctx.effect(() => ctx.mirro.sources.register(createGmailPlugin()), name)
}
