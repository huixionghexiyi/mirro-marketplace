/**
 * @mirro-community/source-gmail (v0.2.0)
 * Zero-dependency Gmail collector for Mirro on DSH.
 *
 * Authentication modes:
 *  1. `app_password` (DEFAULT — Zero JSON, Zero Google Cloud):
 *     Connects directly to `imap.gmail.com:993` over TLS (auto-detecting local HTTP/SOCKS5 proxy)
 *     using Gmail's 16-character App Password + read-only `EXAMINE` + `BODY.PEEK[...]` +
 *     Gmail native `X-GM-RAW` / `X-GM-MSGID` / `X-GM-THRID` / `X-GM-LABELS` + `BODYSTRUCTURE`.
 *  2. `oauth` (Optional advanced mode):
 *     Gmail REST API v1 + OAuth 2.0 PKCE (`gmail.readonly`) for users who already have a GCP OAuth client.
 *
 * Storage policy (by design):
 *  - Text: Subject, sender/recipients, original Gmail web URL, and cleaned plain-text body.
 *  - Images (`image/*`): Only small images (`<= max_image_mb`, default 2 MB) are fetched and
 *    saved into Mirro's SHA-256 deduplicated media store via `media_paths`. Oversized images are
 *    NOT downloaded and instead referenced with filename, size, and the original Gmail URL.
 *  - Non-image file attachments (PDF, Office, ZIP, audio/video, etc.): NEVER downloaded locally;
 *    only metadata (filename, MIME type, size) and the original Gmail web link are retained.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { dirname, extname, join, resolve } from 'node:path'
import tls from 'node:tls'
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
/** @typedef {import('../../sdk/mirro-sdk.d.ts').IngestEventInput} IngestEventInput */

export const name = 'mirro-source-gmail'
export const inject = ['mirro']
export const SOURCE_ID = 'gmail'
export const PLUGIN_VERSION = '0.2.1'

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'
const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'

const DEFAULT_QUERY = 'in:inbox -category:promotions -category:social'
const DEFAULT_MAX_MESSAGES = 50
const DEFAULT_MAX_IMAGE_MB = 2
const MAX_BODY_CHARS = 7000
const HTTP_TIMEOUT_MS = 20_000
const FETCH_CONCURRENCY = 4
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

export function decodeBase64Url(raw) {
  if (!raw || typeof raw !== 'string') return Buffer.alloc(0)
  let s = raw.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
  const pad = s.length % 4
  if (pad === 2) s += '=='
  else if (pad === 3) s += '='
  return Buffer.from(s, 'base64')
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

export function parseGoogleCredentialsInput(raw) {
  const t = String(raw ?? '').trim()
  if (!t) throw new Error('Client ID 或 credentials.json 不能为空')
  if (t.startsWith('{')) {
    const parsed = JSON.parse(t)
    const obj = parsed.installed || parsed.web || parsed
    const clientId = typeof obj?.client_id === 'string' ? obj.client_id.trim() : ''
    if (!clientId) throw new Error('JSON 中未找到 client_id 字段')
    const clientSecret = typeof obj?.client_secret === 'string' && obj.client_secret.trim()
      ? obj.client_secret.trim()
      : null
    return { clientId, clientSecret }
  }
  if (/\s/.test(t)) throw new Error('Google OAuth Client ID 不能包含空格')
  return { clientId: t, clientSecret: null }
}

/**
 * Zero-dependency proxy-aware HTTPS request helper (supports HTTP CONNECT tunnel & macOS system proxy).
 */
export function defaultHttpRequest(urlStr, opts = {}) {
  const { method = 'GET', headers = {}, body = null, proxyUrl = '', timeoutMs = HTTP_TIMEOUT_MS, signal } = opts
  const target = new URL(urlStr)
  const proxy = detectProxyUrl(proxyUrl)

  return new Promise((resolveReq, rejectReq) => {
    if (signal?.aborted) {
      rejectReq(new Error('操作已取消'))
      return
    }
    let settled = false
    let activeReq = null
    let proxyReq = null

    const finish = (err, res) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (err) rejectReq(err)
      else resolveReq(res)
    }

    const onAbort = () => {
      try { activeReq?.destroy() } catch { /* ignore */ }
      try { proxyReq?.destroy() } catch { /* ignore */ }
      finish(new Error('操作已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      try { activeReq?.destroy() } catch { /* ignore */ }
      try { proxyReq?.destroy() } catch { /* ignore */ }
      finish(new Error(`请求超时 (${timeoutMs}ms): ${target.hostname}`))
    }, timeoutMs)

    const sendHttps = socket => {
      const reqHeaders = { ...headers }
      const bodyBuf = body === null || body === undefined
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(String(body), 'utf8')
      if (bodyBuf && !reqHeaders['content-length'] && !reqHeaders['Content-Length']) {
        reqHeaders['content-length'] = String(bodyBuf.length)
      }

      const reqOpts = {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method,
        headers: reqHeaders,
      }
      if (socket) {
        reqOpts.createConnection = () => tls.connect({ socket, servername: target.hostname })
      }
      const mod = target.protocol === 'https:' ? https : http
      activeReq = mod.request(reqOpts, res => {
        const chunks = []
        res.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          finish(undefined, { status: res.statusCode ?? 0, headers: res.headers, text })
        })
        res.on('error', err => finish(err))
      })
      activeReq.on('error', err => finish(err))
      if (bodyBuf) activeReq.write(bodyBuf)
      activeReq.end()
    }

    if (proxy && target.protocol === 'https:' && /^https?:\/\//i.test(proxy)) {
      let pUrl
      try {
        pUrl = new URL(proxy)
      } catch {
        sendHttps(null)
        return
      }
      const authority = `${target.hostname}:${target.port || 443}`
      const connectHeaders = { host: authority }
      if (pUrl.username || pUrl.password) {
        const cred = Buffer.from(`${decodeURIComponent(pUrl.username)}:${decodeURIComponent(pUrl.password)}`).toString('base64')
        connectHeaders['proxy-authorization'] = `Basic ${cred}`
      }
      proxyReq = http.request({
        hostname: pUrl.hostname,
        port: pUrl.port || 80,
        method: 'CONNECT',
        path: authority,
        headers: connectHeaders,
      })
      proxyReq.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy()
          finish(new Error(`代理 CONNECT 失败 (HTTP ${res.statusCode})`))
          return
        }
        sendHttps(socket)
      })
      proxyReq.on('error', err => finish(new Error(`代理连接失败 (${proxy}): ${err.message}`)))
      proxyReq.end()
    } else {
      sendHttps(null)
    }
  })
}

function getHeader(headers, key) {
  const lower = key.toLowerCase()
  for (const h of headers ?? []) {
    if (typeof h?.name === 'string' && h.name.toLowerCase() === lower) {
      return typeof h.value === 'string' ? h.value.trim() : ''
    }
  }
  return ''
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
  const base = accountEmail
    ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(accountEmail)}#all/${encodeURIComponent(messageOrThreadId)}`
    : `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(messageOrThreadId)}`
  return base
}

/**
 * Recursively walk a Gmail REST API message MIME payload and split into:
 *  - plain/html text bodies
 *  - image parts (`image/*`) with metadata & attachmentId/inline data
 *  - non-image file attachments (metadata ONLY, never downloaded)
 */
export function parseGmailMessage(msg, accountEmail = '') {
  const payload = msg?.payload ?? {}
  const headers = Array.isArray(payload.headers) ? payload.headers : []
  const subject = getHeader(headers, 'Subject') || '(无主题)'
  const fromRaw = getHeader(headers, 'From')
  const toRaw = getHeader(headers, 'To')
  const ccRaw = getHeader(headers, 'Cc')
  const dateHeader = getHeader(headers, 'Date')
  const from = parseFromHeader(fromRaw)
  const internalMs = Number(msg?.internalDate)
  const occurredAt = Number.isFinite(internalMs) && internalMs > 0
    ? new Date(internalMs).toISOString()
    : Number.isFinite(Date.parse(dateHeader))
      ? new Date(Date.parse(dateHeader)).toISOString()
      : new Date().toISOString()

  const plainParts = []
  const htmlParts = []
  const images = []
  const files = []

  const walk = part => {
    if (!part || typeof part !== 'object') return
    const mime = String(part.mimeType ?? '').toLowerCase()
    const filename = typeof part.filename === 'string' ? part.filename.trim() : ''
    const body = part.body && typeof part.body === 'object' ? part.body : {}
    const attachmentId = typeof body.attachmentId === 'string' && body.attachmentId.trim() ? body.attachmentId.trim() : null
    const inlineData = typeof body.data === 'string' && body.data.trim() ? body.data.trim() : null
    const size = typeof body.size === 'number' && Number.isFinite(body.size) ? body.size : 0
    const partHeaders = Array.isArray(part.headers) ? part.headers : []
    const contentId = getHeader(partHeaders, 'Content-ID').replace(/^<|>$/g, '')

    if (Array.isArray(part.parts) && part.parts.length > 0) {
      for (const child of part.parts) walk(child)
      return
    }

    if (mime.startsWith('image/')) {
      images.push({
        filename: filename || `image-${images.length + 1}${MIME_EXT[mime] || '.png'}`,
        mimeType: mime,
        size,
        attachmentId,
        inlineData,
        contentId: contentId || null,
      })
      return
    }

    if (filename || attachmentId) {
      files.push({
        filename: filename || 'unnamed-attachment',
        mimeType: mime || 'application/octet-stream',
        size,
        attachmentId,
      })
      return
    }

    if (mime === 'text/plain' && inlineData) {
      const txt = decodeBase64Url(inlineData).toString('utf8').trim()
      if (txt) plainParts.push(txt)
    } else if (mime === 'text/html' && inlineData) {
      const html = decodeBase64Url(inlineData).toString('utf8')
      const txt = stripHtmlToText(html)
      if (txt) htmlParts.push(txt)
    }
  }

  walk(payload)

  let bodyText = plainParts.join('\n\n').trim()
  if (!bodyText) bodyText = htmlParts.join('\n\n').trim()
  if (!bodyText && typeof msg?.snippet === 'string') bodyText = stripHtmlToText(msg.snippet)
  if (bodyText.length > MAX_BODY_CHARS) {
    bodyText = `${bodyText.slice(0, MAX_BODY_CHARS - 1)}…`
  }

  const labels = Array.isArray(msg?.labelIds) ? msg.labelIds.filter(x => typeof x === 'string') : []
  const gmailUrl = buildGmailWebUrl(String(msg?.id ?? ''), accountEmail)

  return {
    id: String(msg?.id ?? ''),
    threadId: String(msg?.threadId ?? ''),
    subject,
    from,
    fromRaw,
    toRaw,
    ccRaw,
    occurredAt,
    internalMs: Number.isFinite(internalMs) ? internalMs : Date.parse(occurredAt),
    labels,
    gmailUrl,
    bodyText,
    images,
    files,
  }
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

function resolveAuthMode(cfg, hasAppPassword, hasOAuthToken) {
  const hasOAuthConfig = hasOAuthToken || Boolean(typeof cfg.client_id === 'string' && cfg.client_id.trim())
  if (cfg.auth_mode === 'oauth' && hasOAuthConfig) {
    return 'oauth'
  }
  if (cfg.auth_mode === 'app_password' || hasAppPassword) {
    return 'app_password'
  }
  if (hasOAuthConfig) {
    return 'oauth'
  }
  return 'app_password'
}

/** @returns {MirroSourcePlugin} */
export function createGmailPlugin(opts = {}) {
  const uiDir = opts.uiDir ?? locateUiDir()
  const httpRequest = opts.httpRequest ?? defaultHttpRequest
  const imapConnect = opts.imapConnect ?? (connectOpts => GmailImapClient.connect(connectOpts))

  function pendingAuthFile(ctx) {
    return join(ctx.dataDir, 'oauth-pending.json')
  }

  async function ensureAccessToken(ctx, proxyUrl, signal) {
    const access = await ctx.secrets.get('access_token')
    const expRaw = await ctx.secrets.get('token_expires_at')
    const expMs = Number(expRaw) || 0
    if (access && expMs > Date.now() + 60_000) {
      return access
    }
    const refresh = await ctx.secrets.get('refresh_token')
    const cfg = await ctx.config.pluginConfig()
    const clientId = typeof cfg.client_id === 'string' ? cfg.client_id.trim() : ''
    const clientSecret = await ctx.secrets.get('client_secret')
    if (!refresh || !clientId) {
      if (access) return access
      throw new Error('Gmail OAuth 尚未完成授权，请使用「应用专用密码」或完成 Google OAuth 登录')
    }
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refresh,
    })
    if (clientSecret) body.set('client_secret', clientSecret)

    const resp = await httpRequest(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      proxyUrl,
      signal,
    })
    if (resp.status !== 200) {
      throw new Error(`刷新 Gmail Token 失败 (HTTP ${resp.status})：请重新授权登录`)
    }
    const json = JSON.parse(resp.text)
    if (!json.access_token) throw new Error('Google 未返回新的 access_token')
    const expiresAt = Date.now() + (Number(json.expires_in) || 3500) * 1000
    await ctx.secrets.set('access_token', String(json.access_token))
    await ctx.secrets.set('token_expires_at', String(expiresAt))
    if (typeof json.refresh_token === 'string' && json.refresh_token.trim()) {
      await ctx.secrets.set('refresh_token', json.refresh_token.trim())
    }
    return String(json.access_token)
  }

  async function gmailGetJson(ctx, path, proxyUrl, signal) {
    const token = await ensureAccessToken(ctx, proxyUrl, signal)
    const resp = await httpRequest(`${GMAIL_API_BASE}${path}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      proxyUrl,
      signal,
    })
    if (resp.status === 401) {
      throw new Error('Gmail 访问令牌失效 (HTTP 401)，请重新登录授权')
    }
    if (resp.status === 403) {
      throw new Error('Gmail API 权限不足 (HTTP 403)：请确认 GCP 项目已启用 Gmail API 且授权勾选了 gmail.readonly')
    }
    if (resp.status !== 200) {
      throw new Error(`Gmail API 请求失败 (HTTP ${resp.status}): ${resp.text.slice(0, 200)}`)
    }
    return JSON.parse(resp.text)
  }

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
    const clientId = typeof cfg.client_id === 'string' ? cfg.client_id.trim() : ''
    const hasSecret = await ctx.secrets.has('client_secret')
    const hasRefresh = await ctx.secrets.has('refresh_token')
    const hasAccess = await ctx.secrets.has('access_token')
    const hasAppPassword = await ctx.secrets.has('app_password')
    const authMode = resolveAuthMode(cfg, hasAppPassword, hasRefresh || hasAccess)
    const accountEmail = typeof cfg.account_email === 'string' ? cfg.account_email.trim() : ''
    const query = typeof cfg.query === 'string' && cfg.query.trim() ? cfg.query.trim() : DEFAULT_QUERY
    const maxMessages = Math.min(300, Math.max(5, Number(cfg.max_messages) || DEFAULT_MAX_MESSAGES))
    const maxImageMb = Math.min(10, Math.max(0.1, Number(cfg.max_image_mb) || DEFAULT_MAX_IMAGE_MB))
    const groupMode = cfg.group_mode === 'by_sender' ? 'by_sender' : 'by_label'
    const proxyUrl = typeof cfg.proxy_url === 'string' ? cfg.proxy_url.trim() : ''
    const detectedProxy = detectProxyUrl(proxyUrl)

    let readiness
    let liveProfile = null
    let loggedIn = false

    if (authMode === 'app_password') {
      loggedIn = Boolean(accountEmail && hasAppPassword)
      if (!accountEmail || !hasAppPassword) {
        readiness = {
          state: 'not_configured',
          message: '填写 Gmail 邮箱与 16 位应用专用密码即可连接（无需 JSON 或 Google Cloud）',
        }
      } else if (force) {
        try {
          const appPassword = await ctx.secrets.get('app_password')
          liveProfile = await testImapConnection(accountEmail, appPassword || '', proxyUrl)
          readiness = {
            state: 'ready',
            message: `已连接 ${accountEmail}（IMAP · 共 ${liveProfile.messagesTotal} 封邮件）`,
          }
        } catch (err) {
          readiness = { state: 'error', message: err instanceof Error ? err.message : String(err) }
        }
      } else {
        readiness = { state: 'ready', message: `已连接 ${accountEmail}（应用专用密码 · IMAP）` }
      }
    } else {
      loggedIn = hasRefresh || hasAccess
      if (!clientId) {
        readiness = { state: 'not_configured', message: '请切换为「应用专用密码（免 JSON）」或填写 OAuth Client ID' }
      } else if (!loggedIn) {
        readiness = { state: 'not_logged_in', message: '已配置 OAuth Client，请点击「使用 Google 授权登录」' }
      } else if (force) {
        try {
          liveProfile = await gmailGetJson(ctx, '/profile', proxyUrl)
          readiness = { state: 'ready', message: `已连接 ${liveProfile.emailAddress || accountEmail || 'Gmail'}` }
        } catch (err) {
          readiness = { state: 'error', message: err instanceof Error ? err.message : String(err) }
        }
      } else {
        readiness = { state: 'ready', message: accountEmail ? `已连接 ${accountEmail}` : '已授权 Gmail' }
      }
    }

    const syncCursorRaw = await ctx.cursors.get('gmail:sync_state').catch(() => null)
    let lastSyncAt = null
    if (syncCursorRaw) {
      try { lastSyncAt = JSON.parse(syncCursorRaw).lastSyncAt ?? null } catch { /* ignore */ }
    }

    return {
      source: SOURCE_ID,
      id: `${SOURCE_ID}/${authMode === 'app_password' ? 'imap' : 'rest'}`,
      title: 'Gmail 邮箱',
      readiness,
      version: PLUGIN_VERSION,
      extra: {
        auth_mode: authMode,
        has_app_password: hasAppPassword,
        client_id: clientId,
        has_client_secret: hasSecret,
        logged_in: loggedIn,
        account_email: liveProfile?.emailAddress || accountEmail || '',
        messages_total: liveProfile?.messagesTotal ?? null,
        oauth_callback_url: ctx.oauthCallbackUrl ?? '',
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

  async function pullViaImap(ctx, cfg, params, signal, onProgress, report) {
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
    onProgress({ conversation: 'Gmail', message: `正在连接 Gmail IMAP (${accountEmail})…`, inserted: 0, skipped: 0 })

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

      // Take the latest maxMessages UIDs (newest first)
      const targetUids = allUids.slice(-maxMessages).reverse()

      // 1. Fetch lightweight metadata + BODYSTRUCTURE in batches (no attachment bytes downloaded!)
      const metaList = []
      for (let i = 0; i < targetUids.length; i += IMAP_META_BATCH) {
        if (signal?.aborted) { report.cancelled = true; break }
        const slice = targetUids.slice(i, i + IMAP_META_BATCH)
        const batchMeta = await client.fetchMetadataBatch(slice, signal)
        metaList.push(...batchMeta)
      }

      // Preserve newest-first order
      metaList.sort((a, b) => b.internalMs - a.internalMs)

      // 2. Skip already-ingested messages before downloading any bodies or images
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

      // 3. Fetch ONLY headers + text part + small images (<= maxImageBytes); NEVER fetch large images or non-image files!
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
                transport: 'imap',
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
  }

  async function pullViaOAuthRest(ctx, cfg, params, signal, onProgress, report) {
    const proxyUrl = typeof cfg.proxy_url === 'string' ? cfg.proxy_url.trim() : ''
    const baseQuery = typeof cfg.query === 'string' && cfg.query.trim() ? cfg.query.trim() : DEFAULT_QUERY
    const maxMessages = Math.min(300, Math.max(5, Number(cfg.max_messages) || DEFAULT_MAX_MESSAGES))
    const maxImageMb = Math.min(10, Math.max(0.1, Number(cfg.max_image_mb) || DEFAULT_MAX_IMAGE_MB))
    const maxImageBytes = Math.round(maxImageMb * 1024 * 1024)
    const groupMode = cfg.group_mode === 'by_sender' ? 'by_sender' : 'by_label'
    let accountEmail = typeof cfg.account_email === 'string' ? cfg.account_email.trim() : ''

    let prevState = null
    const cursorRaw = await ctx.cursors.get('gmail:sync_state')
    if (cursorRaw) {
      try { prevState = JSON.parse(cursorRaw) } catch { prevState = null }
    }

    let profileHistoryId = null
    try {
      const prof = await gmailGetJson(ctx, '/profile', proxyUrl, signal)
      if (typeof prof.emailAddress === 'string' && prof.emailAddress.trim()) {
        accountEmail = prof.emailAddress.trim()
        if (accountEmail !== cfg.account_email) {
          await ctx.config.savePluginConfig({ ...cfg, account_email: accountEmail })
        }
      }
      profileHistoryId = prof.historyId ? String(prof.historyId) : null
    } catch (err) {
      report.errors.push(err instanceof Error ? err.message : String(err))
      return report
    }

    const q = buildEffectiveQuery(baseQuery, params, prevState)
    onProgress({ conversation: 'Gmail', message: `正在检索邮件列表 (${q})…`, inserted: 0, skipped: 0 })

    const messageIds = []
    let pageToken = ''
    while (messageIds.length < maxMessages) {
      if (signal?.aborted) { report.cancelled = true; break }
      const remain = Math.min(100, maxMessages - messageIds.length)
      const qs = new URLSearchParams({ q, maxResults: String(remain) })
      if (pageToken) qs.set('pageToken', pageToken)
      let listRes
      try {
        listRes = await gmailGetJson(ctx, `/messages?${qs.toString()}`, proxyUrl, signal)
      } catch (err) {
        report.errors.push(err instanceof Error ? err.message : String(err))
        return report
      }
      const pageMsgs = Array.isArray(listRes.messages) ? listRes.messages : []
      for (const m of pageMsgs) {
        if (typeof m?.id === 'string' && m.id) messageIds.push(m.id)
      }
      pageToken = typeof listRes.nextPageToken === 'string' ? listRes.nextPageToken : ''
      if (!pageToken || pageMsgs.length === 0) break
    }

    if (messageIds.length === 0) {
      await ctx.cursors.set('gmail:sync_state', JSON.stringify({
        email: accountEmail,
        lastHistoryId: profileHistoryId ?? prevState?.lastHistoryId ?? null,
        lastInternalDateMs: prevState?.lastInternalDateMs ?? Date.now(),
        lastSyncAt: new Date().toISOString(),
      }))
      return report
    }

    const candidateExtIds = messageIds.map(id => `gmail:${id}`)
    let existingSet = new Set()
    if (typeof ctx.bridge?.existingExternalIds === 'function') {
      try {
        const hits = await ctx.bridge.existingExternalIds(SOURCE_ID, candidateExtIds)
        if (Array.isArray(hits)) existingSet = new Set(hits)
      } catch {
        existingSet = new Set()
      }
    }
    const toFetch = messageIds.filter(id => !existingSet.has(`gmail:${id}`))
    report.skipped += messageIds.length - toFetch.length

    if (toFetch.length === 0) {
      onProgress({ conversation: 'Gmail', message: '暂无新增邮件', inserted: 0, skipped: report.skipped })
      await ctx.cursors.set('gmail:sync_state', JSON.stringify({
        email: accountEmail,
        lastHistoryId: profileHistoryId ?? prevState?.lastHistoryId ?? null,
        lastInternalDateMs: prevState?.lastInternalDateMs ?? Date.now(),
        lastSyncAt: new Date().toISOString(),
      }))
      return report
    }

    const stagingDir = join(ctx.dataDir, 'staging', `pull-${Date.now().toString(36)}`)
    mkdirSync(stagingDir, { recursive: true })
    const channelsSeen = new Set()
    let maxInternalDateMs = Number(prevState?.lastInternalDateMs) || 0

    try {
      for (let i = 0; i < toFetch.length; i += FETCH_CONCURRENCY) {
        if (signal?.aborted) { report.cancelled = true; break }
        const slice = toFetch.slice(i, i + FETCH_CONCURRENCY)
        const fetched = await Promise.allSettled(
          slice.map(id => gmailGetJson(ctx, `/messages/${encodeURIComponent(id)}?format=full`, proxyUrl, signal)),
        )

        /** @type {IngestEventInput[]} */
        const batch = []
        const batchTempFiles = []

        for (let k = 0; k < fetched.length; k++) {
          const res = fetched[k]
          const msgId = slice[k]
          if (res.status !== 'fulfilled') {
            report.errors.push(`邮件 ${msgId}: ${res.reason instanceof Error ? res.reason.message : String(res.reason)}`)
            continue
          }
          const parsed = parseGmailMessage(res.value, accountEmail)
          if (parsed.internalMs > maxInternalDateMs) maxInternalDateMs = parsed.internalMs

          const downloadedImagePaths = []
          const downloadedImagesMeta = []
          const skippedImagesMeta = []

          for (let imgIdx = 0; imgIdx < parsed.images.length; imgIdx++) {
            const img = parsed.images[imgIdx]
            if (img.size > maxImageBytes) {
              skippedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: img.size })
              continue
            }
            try {
              let bytes = null
              if (img.inlineData) {
                bytes = decodeBase64Url(img.inlineData)
              } else if (img.attachmentId) {
                const att = await gmailGetJson(
                  ctx,
                  `/messages/${encodeURIComponent(parsed.id)}/attachments/${encodeURIComponent(img.attachmentId)}`,
                  proxyUrl,
                  signal,
                )
                if (typeof att?.data === 'string' && att.data) {
                  bytes = decodeBase64Url(att.data)
                }
              }
              if (!bytes || bytes.length === 0) continue
              if (bytes.length > maxImageBytes) {
                skippedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: bytes.length })
                continue
              }
              const safeName = `${parsed.id}-${imgIdx}-${sanitizeFilename(img.filename, img.mimeType)}`
              const localPath = join(stagingDir, safeName)
              writeFileSync(localPath, bytes)
              downloadedImagePaths.push(localPath)
              batchTempFiles.push(localPath)
              downloadedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: bytes.length })
              report.media_saved += 1
            } catch (err) {
              report.media_failed += 1
              skippedImagesMeta.push({ filename: img.filename, mimeType: img.mimeType, size: img.size })
              report.errors.push(`图片 ${img.filename} 下载失败: ${err instanceof Error ? err.message : String(err)}`)
            }
          }

          const fileMeta = parsed.files.map(f => ({
            filename: f.filename,
            mimeType: f.mimeType,
            size: f.size,
            original_url: parsed.gmailUrl,
          }))

          const channel = channelForEmail(parsed, groupMode)
          channelsSeen.add(channel)

          batch.push({
            external_id: `gmail:${parsed.id}`,
            source_type: SOURCE_ID,
            source_channel: channel,
            canonical_channel: `gmail:${accountEmail || 'me'}:${channel}`,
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
              transport: 'rest',
              downloaded_images: downloadedImagesMeta,
              skipped_images: skippedImagesMeta,
              file_attachments: fileMeta,
            }),
          })
        }

        if (batch.length > 0) {
          const ingestRes = await ctx.ingest(batch, { mode: 'append' })
          report.inserted += ingestRes.inserted
          report.skipped += ingestRes.skipped
          report.redacted += ingestRes.redacted
          report.self_skipped += ingestRes.self_skipped
        }

        for (const f of batchTempFiles) {
          try { rmSync(f, { force: true }) } catch { /* ignore */ }
        }

        onProgress({
          conversation: 'Gmail',
          message: `已处理 ${Math.min(i + slice.length, toFetch.length)}/${toFetch.length} 封邮件（新增 ${report.inserted}，图片 ${report.media_saved}）`,
          inserted: report.inserted,
          skipped: report.skipped,
        })
      }
    } finally {
      try { rmSync(stagingDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }

    report.conversations = channelsSeen.size

    if (!report.cancelled) {
      await ctx.cursors.set('gmail:sync_state', JSON.stringify({
        email: accountEmail,
        lastHistoryId: profileHistoryId ?? prevState?.lastHistoryId ?? null,
        lastInternalDateMs: maxInternalDateMs || Date.now(),
        lastSyncAt: new Date().toISOString(),
      }))
    }

    return report
  }

  return {
    id: SOURCE_ID,
    pkg: '@mirro-community/source-gmail',
    version: PLUGIN_VERSION,
    title: 'Gmail 邮箱',
    description: '免 JSON / 免 Google Cloud：用应用专用密码直连 Gmail IMAP（兼容可选 OAuth），增量保留邮件正文与小图附件，大图和非图片文件仅留原始链接。',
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

    async oauthCallback(ctx, query) {
      if (query.error) {
        return { ok: false, message: `Google 授权被拒绝或失败：${query.error}` }
      }
      const code = typeof query.code === 'string' ? query.code.trim() : ''
      const state = typeof query.state === 'string' ? query.state.trim() : ''
      if (!code || !state) {
        return { ok: false, message: '回调缺少 code 或 state 参数' }
      }

      const pendingPath = pendingAuthFile(ctx)
      if (!existsSync(pendingPath)) {
        return { ok: false, message: '未找到待处理的授权会话，请在 Mirro 中重新发起授权' }
      }
      let pending
      try {
        pending = JSON.parse(readFileSync(pendingPath, 'utf8'))
      } catch {
        return { ok: false, message: '授权会话文件损坏，请重试' }
      }
      if (pending.state !== state) {
        return { ok: false, message: 'OAuth state 校验不匹配（可能已过期或重复打开），请重新发起授权' }
      }

      const cfg = await ctx.config.pluginConfig()
      const proxyUrl = typeof cfg.proxy_url === 'string' ? cfg.proxy_url.trim() : ''
      const clientId = String(pending.clientId || cfg.client_id || '').trim()
      const clientSecret = await ctx.secrets.get('client_secret')

      const body = new URLSearchParams({
        code,
        client_id: clientId,
        redirect_uri: String(pending.redirectUri),
        grant_type: 'authorization_code',
        code_verifier: String(pending.codeVerifier),
      })
      if (clientSecret) body.set('client_secret', clientSecret)

      const resp = await httpRequest(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        proxyUrl,
      })
      if (resp.status !== 200) {
        return { ok: false, message: `换取令牌失败 (HTTP ${resp.status}): ${resp.text.slice(0, 200)}` }
      }

      const tokenJson = JSON.parse(resp.text)
      if (!tokenJson.access_token) {
        return { ok: false, message: 'Google 未返回 access_token' }
      }
      const expiresAt = Date.now() + (Number(tokenJson.expires_in) || 3500) * 1000
      await ctx.secrets.set('access_token', String(tokenJson.access_token))
      await ctx.secrets.set('token_expires_at', String(expiresAt))
      if (typeof tokenJson.refresh_token === 'string' && tokenJson.refresh_token.trim()) {
        await ctx.secrets.set('refresh_token', tokenJson.refresh_token.trim())
      }

      let email = ''
      try {
        const prof = await gmailGetJson(ctx, '/profile', proxyUrl)
        email = typeof prof.emailAddress === 'string' ? prof.emailAddress : ''
      } catch {
        // best effort
      }

      const nextCfg = { ...cfg, auth_mode: 'oauth', ...(email ? { account_email: email } : {}) }
      await ctx.config.savePluginConfig(nextCfg)
      if (email) {
        await ctx.config.setMe(email)
      }
      try { rmSync(pendingPath, { force: true }) } catch { /* ignore */ }
      ctx.emitEvent('gmail:auth', { ok: true, email })
      return { ok: true, message: email ? `已成功连接 Gmail：${email}` : 'Gmail 授权成功' }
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
      const hasAppPassword = await ctx.secrets.has('app_password')
      const hasOAuth = (await ctx.secrets.has('refresh_token')) || (await ctx.secrets.has('access_token'))
      const authMode = resolveAuthMode(cfg, hasAppPassword, hasOAuth)

      if (authMode === 'app_password') {
        return pullViaImap(ctx, cfg, params, signal, onProgress, report)
      }
      return pullViaOAuthRest(ctx, cfg, params, signal, onProgress, report)
    },

    rpc: {
      saveSettings: async (ctx, params) => {
        const cur = await ctx.config.pluginConfig()
        const next = { ...cur }

        if (params.auth_mode === 'app_password' || params.auth_mode === 'oauth') {
          next.auth_mode = params.auth_mode
        }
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
          next.auth_mode = 'app_password'
        }

        if (typeof params.client_input === 'string' && params.client_input.trim()) {
          const parsed = parseGoogleCredentialsInput(params.client_input)
          next.client_id = parsed.clientId
          if (parsed.clientSecret) {
            await ctx.secrets.set('client_secret', parsed.clientSecret)
          }
        }
        if (typeof params.client_secret === 'string' && params.client_secret.trim()) {
          await ctx.secrets.set('client_secret', params.client_secret.trim())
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

      startAuth: async ctx => {
        const cfg = await ctx.config.pluginConfig()
        const clientId = typeof cfg.client_id === 'string' ? cfg.client_id.trim() : ''
        if (!clientId) throw new Error('请先填写并保存 Google OAuth Client ID（或切换为免 JSON 的「应用专用密码」）')
        const redirectUri = ctx.oauthCallbackUrl
        if (!redirectUri) throw new Error('DSH OAuth 回调服务未就绪，请重启 Mirro 后重试')

        const state = randomBytes(16).toString('hex')
        const codeVerifier = randomBytes(32).toString('base64url')
        const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')

        mkdirSync(ctx.dataDir, { recursive: true })
        writeFileSync(
          pendingAuthFile(ctx),
          JSON.stringify({ state, codeVerifier, clientId, redirectUri, createdAt: Date.now() }),
          { mode: 0o600 },
        )

        const authParams = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: GMAIL_READONLY_SCOPE,
          access_type: 'offline',
          prompt: 'consent',
          state,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
        })
        return {
          authUrl: `${GOOGLE_AUTH_ENDPOINT}?${authParams.toString()}`,
          redirectUri,
        }
      },

      testConnection: async ctx => buildStatus(ctx, true),

      logout: async ctx => {
        await ctx.secrets.unset('app_password')
        await ctx.secrets.unset('access_token')
        await ctx.secrets.unset('refresh_token')
        await ctx.secrets.unset('token_expires_at')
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
