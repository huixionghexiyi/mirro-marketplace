/**
 * Zero-dependency Gmail IMAP4rev1 + X-GM-EXT-1 client for Mirro.
 *
 * Capabilities:
 *  - Proxy-aware TLS connection (explicit proxy URL -> env proxy -> macOS `scutil --proxy`,
 *    supporting HTTP CONNECT and SOCKS5 tunnels).
 *  - Binary/literal-safe IMAP response framing (`{N}\r\n<exact N bytes>`).
 *  - Read-only `EXAMINE` on `[Gmail]/All Mail` (localized via `\All` attribute, fallback `INBOX`)
 *    + `BODY.PEEK[...]` so unread emails are NEVER marked as read.
 *  - Native Gmail `X-GM-RAW` search, `X-GM-MSGID`, `X-GM-THRID`, `X-GM-LABELS`.
 *  - Recursive RFC 3501 `BODYSTRUCTURE` parser + RFC 2047 / RFC 2231 / mUTF-7 / QP / Base64
 *    decoders so ONLY text bodies and small images are fetched over the wire while oversized
 *    images and non-image file attachments are NEVER downloaded.
 */
import { execSync } from 'node:child_process'
import net from 'node:net'
import tls from 'node:tls'

const IMAP_HOST = 'imap.gmail.com'
const IMAP_PORT = 993
const DEFAULT_TIMEOUT_MS = 25_000
const PROXY_CACHE_TTL_MS = 60_000

let cachedSystemProxy = { at: 0, value: '' }

/**
 * Detect system proxy URL (explicit -> env -> macOS `scutil --proxy`).
 */
export function detectProxyUrl(explicitProxy = '') {
  const p = typeof explicitProxy === 'string' ? explicitProxy.trim() : ''
  if (p) return p
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const v = process.env[key]?.trim()
    if (v) return v
  }
  if (process.platform === 'darwin') {
    const now = Date.now()
    if (now - cachedSystemProxy.at < PROXY_CACHE_TTL_MS) {
      return cachedSystemProxy.value
    }
    let detected = ''
    try {
      const out = execSync('/usr/sbin/scutil --proxy', {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const pick = re => (out.match(re)?.[1] ?? '').trim()
      if (pick(/HTTPSEnable\s*:\s*(\d)/) === '1' && pick(/HTTPSProxy\s*:\s*(\S+)/) && pick(/HTTPSPort\s*:\s*(\d+)/)) {
        detected = `http://${pick(/HTTPSProxy\s*:\s*(\S+)/)}:${pick(/HTTPSPort\s*:\s*(\d+)/)}`
      } else if (pick(/HTTPEnable\s*:\s*(\d)/) === '1' && pick(/HTTPProxy\s*:\s*(\S+)/) && pick(/HTTPPort\s*:\s*(\d+)/)) {
        detected = `http://${pick(/HTTPProxy\s*:\s*(\S+)/)}:${pick(/HTTPPort\s*:\s*(\d+)/)}`
      } else if (pick(/SOCKSEnable\s*:\s*(\d)/) === '1' && pick(/SOCKSProxy\s*:\s*(\S+)/) && pick(/SOCKSPort\s*:\s*(\d+)/)) {
        detected = `socks5://${pick(/SOCKSProxy\s*:\s*(\S+)/)}:${pick(/SOCKSPort\s*:\s*(\d+)/)}`
      }
    } catch {
      detected = ''
    }
    cachedSystemProxy = { at: now, value: detected }
    return detected
  }
  return ''
}

export function normalizeAppPassword(raw) {
  return String(raw ?? '').replace(/\s+/g, '').trim()
}

export function gmailDecimalIdToHex(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (/^\d+$/.test(s)) {
    try {
      return BigInt(s).toString(16)
    } catch {
      return s
    }
  }
  return s
}

/**
 * Decode IMAP Modified UTF-7 (RFC 3501 §5.1.3) for international Gmail folder/label names.
 */
export function decodeModifiedUtf7(input) {
  const s = String(input ?? '')
  if (!s.includes('&')) return s
  return s.replace(/&([^-]*)-/g, (_m, body) => {
    if (body === '') return '&'
    try {
      const b64 = body.replace(/,/g, '/')
      const buf = Buffer.from(b64, 'base64')
      let out = ''
      for (let i = 0; i + 1 < buf.length; i += 2) {
        out += String.fromCharCode(buf.readUInt16BE(i))
      }
      return out
    } catch {
      return `&${body}-`
    }
  })
}

export function decodeCharsetBuffer(buf, charset = 'utf-8') {
  const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(buf ?? '')
  const cs = String(charset || 'utf-8').trim().toLowerCase().replace(/^["']|["']$/g, '')
  const alias =
    cs === 'gb2312' || cs === 'gb_2312' || cs === 'gbk' || cs === 'x-gbk' || cs === 'cp936'
      ? 'gb18030'
      : cs === 'latin1' || cs === 'us-ascii' || cs === 'ascii'
        ? 'iso-8859-1'
        : cs === 'utf8'
          ? 'utf-8'
          : cs
  try {
    return new TextDecoder(alias, { fatal: false }).decode(raw)
  } catch {
    return raw.toString('utf8')
  }
}

export function decodeQuotedPrintableToBuffer(raw, isHeaderQ = false) {
  const input = Buffer.isBuffer(raw) ? raw.toString('latin1') : String(raw ?? '')
  const normalized = isHeaderQ ? input : input.replace(/=\r?\n/g, '')
  const out = []
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]
    if (isHeaderQ && ch === '_') {
      out.push(0x20)
    } else if (ch === '=' && i + 2 < normalized.length && /^[0-9a-fA-F]{2}$/.test(normalized.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(normalized.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      out.push(normalized.charCodeAt(i) & 0xff)
    }
  }
  return Buffer.from(out)
}

export function decodeTransferEncoding(buf, encoding) {
  const enc = String(encoding || '7bit').trim().toLowerCase()
  const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf ?? ''), 'latin1')
  if (enc === 'base64') {
    const cleaned = raw.toString('ascii').replace(/[^A-Za-z0-9+/=]/g, '')
    return Buffer.from(cleaned, 'base64')
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintableToBuffer(raw, false)
  }
  return raw
}

/**
 * Decode RFC 2047 MIME encoded-words (e.g. `=?UTF-8?B?...?=` / `=?GBK?Q?...?=`).
 */
export function decodeRfc2047(raw) {
  const s = String(raw ?? '')
  if (!s.includes('=?')) return s
  // Collapse linear whitespace between adjacent encoded words per RFC 2047 §6.2
  const collapsed = s.replace(/(\?=\s+)(?==\?[^?\s]+\?[bBqQ]\?)/g, '?=')
  return collapsed.replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, (_m, charset, enc, payload) => {
    try {
      const buf = enc.toUpperCase() === 'B'
        ? Buffer.from(payload, 'base64')
        : decodeQuotedPrintableToBuffer(payload, true)
      return decodeCharsetBuffer(buf, charset)
    } catch {
      return _m
    }
  })
}

/**
 * Decode RFC 2231 parameter value (e.g. `UTF-8''%E6%8A%A5%E5%91%8A.pdf`).
 */
export function decodeRfc2231Value(raw) {
  const s = String(raw ?? '').trim()
  const m = /^([^']*)'[^']*'(.*)$/.exec(s)
  if (!m) return decodeRfc2047(s)
  const charset = m[1] || 'utf-8'
  const encoded = m[2] || ''
  const bytes = []
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%' && i + 2 < encoded.length && /^[0-9a-fA-F]{2}$/.test(encoded.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(encoded.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(encoded.charCodeAt(i) & 0xff)
    }
  }
  return decodeCharsetBuffer(Buffer.from(bytes), charset)
}

/**
 * Parse RFC 5322 raw header block into lowercase-keyed decoded strings.
 */
export function parseRawHeaders(buf) {
  const text = (Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf ?? ''))
    .replace(/\r\n/g, '\n')
    .replace(/\n[ \t]+/g, ' ')
  const out = {}
  for (const line of text.split('\n')) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim().toLowerCase()
    const v = decodeRfc2047(line.slice(idx + 1).trim())
    if (k && !(k in out)) out[k] = v
  }
  return out
}

const LIT_SENTINEL_RE = /^\x00LIT(\d+)\x00$/

/**
 * Parse an IMAP S-expression line (with `\x00LIT<n>\x00` literal placeholders) into nested JS values.
 * Bracketed section names like `BODY[HEADER.FIELDS (SUBJECT FROM)]` stay intact as single atom tokens.
 */
export function parseImapSexps(line, literals = []) {
  let pos = 0
  const len = line.length

  function skipWs() {
    while (pos < len && (line[pos] === ' ' || line[pos] === '\t')) pos++
  }

  function parseList() {
    pos++ // skip '('
    const arr = []
    while (pos < len) {
      skipWs()
      if (pos >= len) break
      if (line[pos] === ')') {
        pos++
        return arr
      }
      arr.push(parseValue())
    }
    return arr
  }

  function parseQuoted() {
    pos++ // skip '"'
    let out = ''
    while (pos < len) {
      const ch = line[pos++]
      if (ch === '\\' && pos < len) {
        out += line[pos++]
      } else if (ch === '"') {
        break
      } else {
        out += ch
      }
    }
    return out
  }

  function parseAtom() {
    const start = pos
    while (pos < len) {
      const ch = line[pos]
      if (ch === ' ' || ch === '\t' || ch === '(' || ch === ')') break
      if (ch === '[') {
        pos++
        while (pos < len && line[pos] !== ']') pos++
        if (pos < len) pos++
        continue
      }
      pos++
    }
    const token = line.slice(start, pos)
    const litMatch = LIT_SENTINEL_RE.exec(token)
    if (litMatch) {
      return literals[Number(litMatch[1])] ?? Buffer.alloc(0)
    }
    if (token === 'NIL') return null
    if (/^\d+$/.test(token) && token.length <= 15) return Number(token)
    return token
  }

  function parseValue() {
    skipWs()
    if (pos >= len) return null
    if (line[pos] === '(') return parseList()
    if (line[pos] === '"') return parseQuoted()
    return parseAtom()
  }

  const items = []
  while (pos < len) {
    skipWs()
    if (pos >= len) break
    items.push(parseValue())
  }
  return items
}

function pairsToMap(list) {
  const map = new Map()
  if (!Array.isArray(list)) return map
  for (let i = 0; i + 1 < list.length; i += 2) {
    const k = String(list[i] ?? '').toLowerCase()
    const rawVal = list[i + 1]
    const v = Buffer.isBuffer(rawVal) ? rawVal.toString('utf8') : String(rawVal ?? '')
    if (k) map.set(k, v)
  }
  return map
}

function extractParamFilename(paramMap) {
  if (!paramMap || paramMap.size === 0) return ''
  for (const base of ['filename', 'name']) {
    if (paramMap.has(`${base}*`)) {
      return decodeRfc2231Value(paramMap.get(`${base}*`))
    }
    // Continuation parameters: filename*0*, filename*1*, ...
    const contParts = []
    for (let idx = 0; idx < 32; idx++) {
      const starKey = `${base}*${idx}*`
      const plainKey = `${base}*${idx}`
      if (paramMap.has(starKey)) contParts.push(paramMap.get(starKey))
      else if (paramMap.has(plainKey)) contParts.push(paramMap.get(plainKey))
      else break
    }
    if (contParts.length > 0) {
      return decodeRfc2231Value(contParts.join(''))
    }
    if (paramMap.has(base)) {
      return decodeRfc2047(paramMap.get(base))
    }
  }
  return ''
}

/**
 * Walk an IMAP `BODYSTRUCTURE` S-expression into plain/html text parts, image parts, and
 * non-image file attachments (with exact IMAP section numbers like `1.1`, `2`, etc.).
 */
export function walkBodyStructure(bs) {
  const plainParts = []
  const htmlParts = []
  const images = []
  const files = []

  function walk(node, prefix) {
    if (!Array.isArray(node) || node.length === 0) return

    // Multipart node: starts with one or more nested arrays
    if (Array.isArray(node[0])) {
      let i = 0
      while (i < node.length && Array.isArray(node[i])) {
        const childSection = prefix ? `${prefix}.${i + 1}` : String(i + 1)
        walk(node[i], childSection)
        i++
      }
      return
    }

    const section = prefix || '1'
    const type = String(node[0] ?? '').toLowerCase()
    const subtype = String(node[1] ?? '').toLowerCase()
    const mimeType = type && subtype ? `${type}/${subtype}` : 'application/octet-stream'
    const params = pairsToMap(node[2])
    const contentId = typeof node[3] === 'string' ? node[3].replace(/^<|>$/g, '') : null
    const encoding = String(node[5] ?? '7bit').toLowerCase()
    const octets = Number(node[6]) || 0
    const estimatedSize = encoding === 'base64' ? Math.floor(octets * 0.75) : octets

    // Disposition position depends on media type (RFC 3501 §7.4.2)
    let dispNode = null
    if (type === 'text') dispNode = node[9]
    else if (type === 'message' && subtype === 'rfc822') dispNode = node[11]
    else dispNode = node[8]

    let disposition = ''
    let dispParams = new Map()
    if (Array.isArray(dispNode)) {
      disposition = String(dispNode[0] ?? '').toLowerCase()
      dispParams = pairsToMap(dispNode[1])
    }

    const filename = (extractParamFilename(dispParams) || extractParamFilename(params)).trim()
    const charset = params.get('charset') || 'utf-8'

    if (mimeType.startsWith('image/')) {
      images.push({
        section,
        filename,
        mimeType,
        encoding,
        octets,
        size: estimatedSize,
        contentId,
      })
      return
    }

    if ((mimeType === 'text/plain' || mimeType === 'text/html') && disposition !== 'attachment' && !filename) {
      const item = { section, mimeType, charset, encoding, octets }
      if (mimeType === 'text/plain') plainParts.push(item)
      else htmlParts.push(item)
      return
    }

    // Any other part (PDF, Office, ZIP, audio/video, attached txt/html, etc.) -> metadata ONLY
    if (filename || disposition === 'attachment' || (type !== 'text' && type !== 'multipart')) {
      files.push({
        section,
        filename: filename || `attachment-${files.length + 1}`,
        mimeType,
        size: estimatedSize,
      })
    }
  }

  walk(bs, '')
  return { plainParts, htmlParts, images, files }
}

export function normalizeGmailImapLabels(rawLabels) {
  const out = []
  if (!Array.isArray(rawLabels)) return out
  for (const raw of rawLabels) {
    const s = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw ?? '')
    if (!s) continue
    const lower = s.toLowerCase()
    if (lower === '\\inbox') out.push('INBOX')
    else if (lower === '\\important') out.push('IMPORTANT')
    else if (lower === '\\starred') out.push('STARRED')
    else if (lower === '\\sent') out.push('SENT')
    else if (lower === '\\draft') out.push('DRAFT')
    else if (lower === '\\trash' || lower === '\\spam' || lower === '\\all' || lower === '\\muted') continue
    else {
      const decoded = decodeModifiedUtf7(s.replace(/^\\+/, ''))
      if (decoded) out.push(decoded)
    }
  }
  return out
}

/**
 * Open a TLS socket to `host:port`, optionally tunneling through an HTTP CONNECT or SOCKS5 proxy.
 */
function openProxiedTlsSocket({ host, port, proxyUrl, timeoutMs, signal }) {
  return new Promise((resolveSock, rejectSock) => {
    if (signal?.aborted) {
      rejectSock(new Error('操作已取消'))
      return
    }
    let settled = false
    let rawSock = null
    let tlsSock = null

    const finish = (err, sock) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (err) {
        try { tlsSock?.destroy() } catch { /* ignore */ }
        try { rawSock?.destroy() } catch { /* ignore */ }
        rejectSock(err)
      } else {
        resolveSock(sock)
      }
    }

    const onAbort = () => finish(new Error('操作已取消'))
    signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      finish(new Error(`连接 ${host}:${port} 超时（${Math.round(timeoutMs / 1000)}s），如在国内网络请确认本地代理已开启`))
    }, timeoutMs)

    const upgradeTls = underlying => {
      tlsSock = underlying
        ? tls.connect({ socket: underlying, servername: host }, () => finish(null, tlsSock))
        : tls.connect({ host, port, servername: host }, () => finish(null, tlsSock))
      tlsSock.on('error', err => finish(new Error(`TLS 握手失败 (${host}): ${err.message}`)))
    }

    const effectiveProxy = detectProxyUrl(proxyUrl)
    if (!effectiveProxy) {
      upgradeTls(null)
      return
    }

    let pUrl
    try {
      pUrl = new URL(effectiveProxy)
    } catch {
      upgradeTls(null)
      return
    }

    const pPort = Number(pUrl.port) || (pUrl.protocol.startsWith('socks') ? 1080 : 80)

    if (pUrl.protocol === 'http:' || pUrl.protocol === 'https:') {
      rawSock = net.connect({ host: pUrl.hostname, port: pPort }, () => {
        const lines = [`CONNECT ${host}:${port} HTTP/1.1`, `Host: ${host}:${port}`]
        if (pUrl.username || pUrl.password) {
          const cred = Buffer.from(`${decodeURIComponent(pUrl.username)}:${decodeURIComponent(pUrl.password)}`).toString('base64')
          lines.push(`Proxy-Authorization: Basic ${cred}`)
        }
        rawSock.write(`${lines.join('\r\n')}\r\n\r\n`)
      })
      rawSock.on('error', err => finish(new Error(`代理连接失败 (${effectiveProxy}): ${err.message}`)))

      let headerBuf = Buffer.alloc(0)
      const onData = chunk => {
        headerBuf = Buffer.concat([headerBuf, chunk])
        const idx = headerBuf.indexOf('\r\n\r\n')
        if (idx === -1) return
        rawSock.removeListener('data', onData)
        const head = headerBuf.subarray(0, idx).toString('latin1')
        const firstLine = head.split('\r\n')[0] || ''
        if (!/\s200\b/.test(firstLine)) {
          finish(new Error(`代理隧道建立失败 (${effectiveProxy}): ${firstLine}`))
          return
        }
        const leftover = headerBuf.subarray(idx + 4)
        if (leftover.length > 0) rawSock.unshift(leftover)
        upgradeTls(rawSock)
      }
      rawSock.on('data', onData)
      return
    }

    if (pUrl.protocol === 'socks5:' || pUrl.protocol === 'socks5h:') {
      rawSock = net.connect({ host: pUrl.hostname, port: pPort }, () => {
        const hasAuth = Boolean(pUrl.username || pUrl.password)
        rawSock.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]))
      })
      rawSock.on('error', err => finish(new Error(`SOCKS5 代理连接失败 (${effectiveProxy}): ${err.message}`)))

      let stage = 'greeting'
      let buf = Buffer.alloc(0)
      const sendConnect = () => {
        stage = 'connect'
        const hostBuf = Buffer.from(host, 'ascii')
        const req = Buffer.alloc(4 + 1 + hostBuf.length + 2)
        req[0] = 0x05
        req[1] = 0x01
        req[2] = 0x00
        req[3] = 0x03
        req[4] = hostBuf.length
        hostBuf.copy(req, 5)
        req.writeUInt16BE(port, 5 + hostBuf.length)
        rawSock.write(req)
      }

      const onData = chunk => {
        buf = Buffer.concat([buf, chunk])
        if (stage === 'greeting') {
          if (buf.length < 2) return
          const method = buf[1]
          buf = buf.subarray(2)
          if (method === 0x00) {
            sendConnect()
          } else if (method === 0x02) {
            stage = 'auth'
            const u = Buffer.from(decodeURIComponent(pUrl.username || ''), 'utf8')
            const p = Buffer.from(decodeURIComponent(pUrl.password || ''), 'utf8')
            rawSock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]))
          } else {
            finish(new Error(`SOCKS5 代理拒绝认证方式 (0x${method?.toString(16)})`))
          }
        } else if (stage === 'auth') {
          if (buf.length < 2) return
          const ok = buf[1] === 0x00
          buf = buf.subarray(2)
          if (!ok) {
            finish(new Error('SOCKS5 代理用户名或密码认证失败'))
            return
          }
          sendConnect()
        } else if (stage === 'connect') {
          if (buf.length < 4) return
          if (buf[1] !== 0x00) {
            finish(new Error(`SOCKS5 连接目标失败 (code ${buf[1]})`))
            return
          }
          const atyp = buf[3]
          let totalLen = 0
          if (atyp === 0x01) totalLen = 10
          else if (atyp === 0x04) totalLen = 22
          else if (atyp === 0x03) {
            if (buf.length < 5) return
            totalLen = 4 + 1 + buf[4] + 2
          } else {
            finish(new Error(`SOCKS5 未知地址类型 (${atyp})`))
            return
          }
          if (buf.length < totalLen) return
          const leftover = buf.subarray(totalLen)
          rawSock.removeListener('data', onData)
          if (leftover.length > 0) rawSock.unshift(leftover)
          upgradeTls(rawSock)
        }
      }
      rawSock.on('data', onData)
      return
    }

    upgradeTls(null)
  })
}

export class GmailImapClient {
  constructor(socket, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.socket = socket
    this.timeoutMs = timeoutMs
    this.tagSeq = 0
    this.buf = Buffer.alloc(0)
    this.frameMode = 'line'
    this.neededBytes = 0
    this.curLine = ''
    this.curLiterals = []
    this.waiter = null
    this.closed = false
    this.closeErr = null
    this.pendingResponses = []

    socket.on('data', chunk => this._onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    socket.on('error', err => this._onClose(err))
    socket.on('close', () => this._onClose(new Error('IMAP 连接已关闭')))
  }

  static async connect(opts = {}) {
    const host = opts.host || IMAP_HOST
    const port = opts.port || IMAP_PORT
    const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS
    const sock = opts.socket
      ? opts.socket
      : await openProxiedTlsSocket({ host, port, proxyUrl: opts.proxyUrl || '', timeoutMs, signal: opts.signal })
    const client = new GmailImapClient(sock, { timeoutMs })
    await client._waitGreeting(opts.signal)
    return client
  }

  _onClose(err) {
    if (this.closed) return
    this.closed = true
    this.closeErr = err
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      if (w.timer) clearTimeout(w.timer)
      w.reject(err)
    }
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk])
    while (true) {
      if (this.frameMode === 'line') {
        const crlf = this.buf.indexOf('\r\n')
        if (crlf === -1) return
        const rawLine = this.buf.subarray(0, crlf).toString('latin1')
        this.buf = this.buf.subarray(crlf + 2)
        const litMatch = /\{(\d+)\}$/.exec(rawLine)
        if (litMatch) {
          const idx = this.curLiterals.length
          this.curLine += rawLine.slice(0, litMatch.index) + `\x00LIT${idx}\x00`
          this.neededBytes = Number(litMatch[1])
          this.frameMode = 'literal'
          continue
        }
        const fullLine = this.curLine + rawLine
        const literals = this.curLiterals
        this.curLine = ''
        this.curLiterals = []
        this._dispatchFrame({ line: fullLine, literals })
      } else {
        if (this.buf.length < this.neededBytes) return
        const litBuf = Buffer.from(this.buf.subarray(0, this.neededBytes))
        this.buf = this.buf.subarray(this.neededBytes)
        this.curLiterals.push(litBuf)
        this.neededBytes = 0
        this.frameMode = 'line'
      }
    }
  }

  _dispatchFrame(frame) {
    if (this.waiter) {
      this.waiter.onFrame(frame)
    } else {
      this.pendingResponses.push(frame)
    }
  }

  _waitGreeting(signal) {
    return new Promise((resolve, reject) => {
      const check = frame => {
        if (frame.line.startsWith('* OK') || frame.line.startsWith('* PREAUTH')) {
          cleanup()
          resolve(frame.line)
        } else if (frame.line.startsWith('* BYE')) {
          cleanup()
          reject(new Error(`IMAP 服务器拒绝连接: ${frame.line}`))
        }
      }
      const onAbort = () => { cleanup(); reject(new Error('操作已取消')) }
      const timer = setTimeout(() => { cleanup(); reject(new Error('等待 Gmail IMAP 握手超时')) }, this.timeoutMs)
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (this.waiter?.onFrame === check) this.waiter = null
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiter = { onFrame: check, reject, timer }
      while (this.pendingResponses.length > 0 && this.waiter) {
        check(this.pendingResponses.shift())
      }
    })
  }

  /**
   * Send an IMAP command (supports optional UTF-8 literal continuation chunk).
   */
  command(cmdText, { literal = null, signal = null, timeoutMs = this.timeoutMs } = {}) {
    if (this.closed) return Promise.reject(this.closeErr || new Error('IMAP 连接已关闭'))
    const tag = `m${++this.tagSeq}`
    return new Promise((resolve, reject) => {
      const untagged = []
      let literalSent = false

      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (this.waiter?.tag === tag) this.waiter = null
      }

      const onAbort = () => {
        cleanup()
        reject(new Error('操作已取消'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`IMAP 命令超时: ${cmdText.split(' ')[0]}`))
      }, timeoutMs)

      const onFrame = frame => {
        const line = frame.line
        if (line.startsWith('+')) {
          if (literal && !literalSent) {
            literalSent = true
            this.socket.write(literal)
            this.socket.write('\r\n')
          }
          return
        }
        if (line.startsWith(`${tag} `)) {
          cleanup()
          const rest = line.slice(tag.length + 1)
          if (rest.startsWith('OK')) {
            resolve({ ok: true, statusLine: rest, untagged })
          } else {
            reject(new Error(rest))
          }
          return
        }
        if (line.startsWith('* ')) {
          untagged.push(frame)
        }
      }

      this.waiter = { tag, onFrame, reject, timer }

      if (literal) {
        const litBuf = Buffer.isBuffer(literal) ? literal : Buffer.from(String(literal), 'utf8')
        this.socket.write(`${tag} ${cmdText} {${litBuf.length}}\r\n`)
      } else {
        this.socket.write(`${tag} ${cmdText}\r\n`)
      }
    })
  }

  async authenticatePlain(email, appPassword, signal) {
    const cleanEmail = String(email ?? '').trim()
    const cleanPass = normalizeAppPassword(appPassword)
    const token = Buffer.from(`\0${cleanEmail}\0${cleanPass}`, 'utf8').toString('base64')
    try {
      await this.command(`AUTHENTICATE PLAIN ${token}`, { signal })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/IMAP.*disabled/i.test(msg)) {
        throw new Error('该 Gmail 账号尚未开启 IMAP：请前往 Gmail 网页设置 → 转发和 POP/IMAP 中启用 IMAP')
      }
      if (/Invalid credentials|AUTHENTICATIONFAILED|Application-specific password|Web login required/i.test(msg)) {
        throw new Error('Gmail 邮箱或应用专用密码验证失败：请确认已开启 Google 两步验证，并使用 16 位「应用专用密码」（非普通账号密码）')
      }
      throw new Error(`Gmail 登录失败：${msg}`)
    }
  }

  async findAllMailMailbox(signal) {
    try {
      const res = await this.command('LIST "" "*"', { signal })
      for (const frame of res.untagged) {
        const m = /^\* LIST \(([^)]*)\) (?:"[^"]*"|NIL) (.+)$/.exec(frame.line)
        if (!m) continue
        const attrs = m[1] || ''
        if (/\\All\b/i.test(attrs)) {
          const parsed = parseImapSexps(m[2], frame.literals)
          const rawName = parsed[0]
          if (typeof rawName === 'string' && rawName) return rawName
          if (Buffer.isBuffer(rawName)) return rawName.toString('utf8')
        }
      }
    } catch {
      // fall back to INBOX
    }
    return 'INBOX'
  }

  async examineMailbox(mailbox, signal) {
    const quoted = `"${String(mailbox).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    const res = await this.command(`EXAMINE ${quoted}`, { signal })
    let exists = 0
    for (const frame of res.untagged) {
      const m = /^\* (\d+) EXISTS\b/i.exec(frame.line)
      if (m) exists = Number(m[1]) || 0
    }
    return { mailbox, exists }
  }

  async searchGmRaw(query, signal) {
    const q = String(query ?? '').trim() || 'in:inbox'
    const isAscii = /^[\x20-\x7E]*$/.test(q)
    let res
    if (isAscii) {
      const escaped = q.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      res = await this.command(`UID SEARCH X-GM-RAW "${escaped}"`, { signal })
    } else {
      res = await this.command('UID SEARCH CHARSET UTF-8 X-GM-RAW', {
        literal: Buffer.from(q, 'utf8'),
        signal,
      })
    }
    const uids = []
    for (const frame of res.untagged) {
      if (!/^\* SEARCH\b/i.test(frame.line)) continue
      const rest = frame.line.replace(/^\* SEARCH\s*/i, '').trim()
      if (!rest) continue
      for (const tok of rest.split(/\s+/)) {
        const n = Number(tok)
        if (Number.isInteger(n) && n > 0) uids.push(n)
      }
    }
    return uids
  }

  async fetchMetadataBatch(uids, signal) {
    if (!uids || uids.length === 0) return []
    const seq = uids.join(',')
    const res = await this.command(
      `UID FETCH ${seq} (UID INTERNALDATE X-GM-MSGID X-GM-THRID X-GM-LABELS BODYSTRUCTURE)`,
      { signal },
    )
    const items = []
    for (const frame of res.untagged) {
      const m = /^\* \d+ FETCH (\([\s\S]*\))$/.exec(frame.line)
      if (!m) continue
      const parsed = parseImapSexps(m[1], frame.literals)
      const list = Array.isArray(parsed[0]) ? parsed[0] : []
      const map = {}
      for (let i = 0; i + 1 < list.length; i += 2) {
        const key = String(list[i] ?? '').toUpperCase()
        map[key] = list[i + 1]
      }
      const uid = Number(map.UID) || 0
      if (!uid) continue
      const msgIdHex = gmailDecimalIdToHex(map['X-GM-MSGID']) || String(uid)
      const threadIdHex = gmailDecimalIdToHex(map['X-GM-THRID']) || msgIdHex
      const internalDateStr = typeof map.INTERNALDATE === 'string' ? map.INTERNALDATE : ''
      const internalMs = Number.isFinite(Date.parse(internalDateStr)) ? Date.parse(internalDateStr) : Date.now()
      const labels = normalizeGmailImapLabels(map['X-GM-LABELS'])
      const structure = walkBodyStructure(map.BODYSTRUCTURE)
      items.push({
        uid,
        msgIdHex,
        threadIdHex,
        internalDateStr,
        internalMs,
        labels,
        structure,
      })
    }
    return items
  }

  /**
   * Fetch ONLY the headers + selected MIME sections (text + small images) via `BODY.PEEK[...]`.
   */
  async fetchMessageParts(uid, sections, signal) {
    const items = ['BODY.PEEK[HEADER.FIELDS (SUBJECT FROM TO CC DATE)]']
    for (const sec of sections) {
      items.push(`BODY.PEEK[${sec}]`)
    }
    const res = await this.command(`UID FETCH ${uid} (${items.join(' ')})`, { signal })
    const out = { headersBuf: Buffer.alloc(0), parts: new Map() }
    for (const frame of res.untagged) {
      const m = /^\* \d+ FETCH (\([\s\S]*\))$/.exec(frame.line)
      if (!m) continue
      const parsed = parseImapSexps(m[1], frame.literals)
      const list = Array.isArray(parsed[0]) ? parsed[0] : []
      for (let i = 0; i + 1 < list.length; i += 2) {
        const key = String(list[i] ?? '')
        const val = list[i + 1]
        const buf = Buffer.isBuffer(val) ? val : Buffer.from(String(val ?? ''), 'latin1')
        const upper = key.toUpperCase()
        if (upper.startsWith('BODY[HEADER')) {
          out.headersBuf = buf
        } else {
          const secMatch = /^BODY\[([^\]]+)\]/i.exec(key)
          if (secMatch?.[1]) {
            out.parts.set(secMatch[1], buf)
          }
        }
      }
    }
    return out
  }

  async close() {
    if (this.closed) return
    try {
      await this.command('LOGOUT', { timeoutMs: 3000 })
    } catch {
      // ignore
    }
    try { this.socket.end() } catch { /* ignore */ }
    try { this.socket.destroy() } catch { /* ignore */ }
  }
}
