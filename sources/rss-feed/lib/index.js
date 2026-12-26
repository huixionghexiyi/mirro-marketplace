/**
 * @mirro-community/source-rss-feed
 * Zero-dependency RSS 2.0 & Atom collector for Mirro on DSH.
 */
import { createHash } from 'node:crypto'

/** @typedef {import('../../sdk/mirro-sdk.d.ts').MirroCordisContext} MirroCordisContext */
/** @typedef {import('../../sdk/mirro-sdk.d.ts').MirroSourcePlugin} MirroSourcePlugin */
/** @typedef {import('../../sdk/mirro-sdk.d.ts').IngestEventInput} IngestEventInput */

export const name = 'mirro-source-rss-feed'
export const inject = ['mirro']
export const SOURCE_ID = 'rss_feed'

const MAX_CONTENT_CHARS = 5000
const FETCH_TIMEOUT_MS = 15_000
const MAX_SEEN_IDS = 300

const HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeEntities(input) {
  return String(input ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = Number.parseInt(hex, 16)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = Number.parseInt(dec, 10)
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : ''
    })
    .replace(/&([a-zA-Z]+);/g, (m, key) => HTML_ENTITIES[key.toLowerCase()] ?? m)
}

function stripHtml(raw) {
  const decoded = decodeEntities(raw)
  return decoded
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/blockquote)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

function extractTag(block, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i')
    const m = re.exec(block)
    if (m && m[1] !== undefined) return m[1].trim()
  }
  return ''
}

function extractAtomLink(block) {
  const alt = /<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(block)
  if (alt?.[1]) return decodeEntities(alt[1]).trim()
  const any = /<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i.exec(block)
  if (any?.[1]) return decodeEntities(any[1]).trim()
  return stripHtml(extractTag(block, ['link']))
}

function normalizeIsoDate(raw) {
  const s = stripHtml(raw)
  if (!s) return new Date().toISOString()
  const ms = Date.parse(s)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString()
}

/**
 * Parse RSS 2.0 or Atom XML text into normalized feed metadata and items.
 * Exported for unit testing.
 */
export function parseFeedXml(xmlText, fallbackTitle = 'RSS Feed') {
  const xml = String(xmlText ?? '')
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml)

  if (isAtom) {
    const head = xml.split(/<entry[\s>]/i)[0] ?? xml
    const feedTitle = stripHtml(extractTag(head, ['title'])) || fallbackTitle
    const items = []
    const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi
    let m
    while ((m = entryRe.exec(xml)) !== null) {
      const blk = m[1] ?? ''
      const title = stripHtml(extractTag(blk, ['title'])) || '(无标题)'
      const link = extractAtomLink(blk)
      const id = stripHtml(extractTag(blk, ['id'])) || link || title
      const bodyRaw = extractTag(blk, ['content', 'summary'])
      const body = stripHtml(bodyRaw)
      const authorBlk = extractTag(blk, ['author'])
      const author = stripHtml(extractTag(authorBlk, ['name'])) || stripHtml(authorBlk) || feedTitle
      const publishedAt = normalizeIsoDate(extractTag(blk, ['published', 'updated']))
      items.push({ id, title, link, body, author, publishedAt })
    }
    return { feedTitle, items }
  }

  const head = xml.split(/<item[\s>]/i)[0] ?? xml
  const feedTitle = stripHtml(extractTag(head, ['title'])) || fallbackTitle
  const items = []
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi
  let m
  while ((m = itemRe.exec(xml)) !== null) {
    const blk = m[1] ?? ''
    const title = stripHtml(extractTag(blk, ['title'])) || '(无标题)'
    const link = stripHtml(extractTag(blk, ['link']))
    const id = stripHtml(extractTag(blk, ['guid'])) || link || title
    const bodyRaw = extractTag(blk, ['content:encoded', 'description', 'summary'])
    const body = stripHtml(bodyRaw)
    const author = stripHtml(extractTag(blk, ['dc:creator', 'author'])) || feedTitle
    const publishedAt = normalizeIsoDate(extractTag(blk, ['pubDate', 'dc:date', 'updated']))
    items.push({ id, title, link, body, author, publishedAt })
  }
  return { feedTitle, items }
}

/**
 * Parse multiline feed configuration (`URL` or `Custom Name | URL`).
 */
export function parseFeedList(raw) {
  const lines = String(raw ?? '').split(/\r?\n/)
  const feeds = []
  const seen = new Set()
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    let label = ''
    let url = trimmed
    const pipeIdx = trimmed.indexOf('|')
    if (pipeIdx > 0) {
      label = trimmed.slice(0, pipeIdx).trim()
      url = trimmed.slice(pipeIdx + 1).trim()
    }
    if (!/^https?:\/\//i.test(url)) continue
    if (seen.has(url)) continue
    seen.add(url)
    feeds.push({ label, url })
  }
  return feeds
}

function sha16(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function truncateText(text, maxLen) {
  if (!text || text.length <= maxLen) return text
  return `${text.slice(0, maxLen - 1)}…`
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

/** @returns {MirroSourcePlugin} */
export function createRssFeedPlugin(fetchImpl = globalThis.fetch) {
  async function fetchXml(url, token, userAgent, signal) {
    const headers = {
      accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      'user-agent': userAgent || 'Mirro-RSS-Collector/0.1 (+https://github.com/huixionghexiyi/mirro-marketplace)',
    }
    if (token) headers.authorization = `Bearer ${token}`
    const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
    const combinedSignal = signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal
    const resp = await fetchImpl(url, { headers, signal: combinedSignal })
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} ${resp.statusText || ''}`.trim())
    }
    return resp.text()
  }

  return {
    id: SOURCE_ID,
    pkg: '@mirro-community/source-rss-feed',
    version: '0.1.0',
    title: 'RSS / Atom 订阅源',
    description: '增量采集 RSS 2.0 与 Atom 博客、资讯与更新日志，支持多源配置与正文清洗。',
    badge: 'RS',
    accentColor: '#FF9500',
    category: 'feed',
    defaultTag: '#订阅',
    capabilities: ['pull', 'time_range'],
    ui: { mode: 'schema' },
    configSchema: [
      {
        key: 'feeds',
        label: '订阅源列表（每行一个，支持「别名 | URL」格式）',
        type: 'textarea',
        required: true,
        placeholder: '阮一峰的网络日志 | https://www.ruanyifeng.com/blog/atom.xml\nhttps://hnrss.org/frontpage',
        description: '以 # 开头的行将被忽略。',
      },
      {
        key: 'max_items_per_feed',
        label: '单源每次最多采集条数',
        type: 'number',
        default: 30,
        description: '限制首次拉取体积，防止旧归档一次性灌入过多内容（1–200）。',
      },
      {
        key: 'default_tag',
        label: '默认标签',
        type: 'string',
        default: '#订阅',
        placeholder: '#订阅',
      },
      {
        key: 'user_agent',
        label: '自定义 User-Agent（可选）',
        type: 'string',
        placeholder: 'Mirro-RSS-Collector/0.1',
      },
      {
        key: 'bearer_token',
        label: '私有订阅 Bearer Token（可选）',
        type: 'secret',
        description: '仅在拉取需要鉴权的私有 RSS 时填写，安全存于本机隔离凭据。',
      },
    ],
    actions: [
      { id: 'test_feeds', label: '测试所有订阅源', variant: 'primary' },
      { id: 'reset_cursors', label: '重置增量游标', variant: 'danger' },
    ],

    async status(ctx) {
      const cfg = await ctx.config.pluginConfig()
      const feeds = parseFeedList(cfg.feeds)
      if (feeds.length === 0) {
        return {
          source: SOURCE_ID,
          id: `${SOURCE_ID}/default`,
          title: 'RSS / Atom 订阅源',
          readiness: { state: 'not_configured', message: '请添加至少一个以 http(s):// 开头的 RSS/Atom 订阅地址' },
          version: '0.1.0',
        }
      }
      return {
        source: SOURCE_ID,
        id: `${SOURCE_ID}/default`,
        title: 'RSS / Atom 订阅源',
        readiness: { state: 'ready', message: `已配置 ${feeds.length} 个订阅源` },
        version: '0.1.0',
        extra: { feed_count: feeds.length },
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
        errors: [],
      }

      const cfg = await ctx.config.pluginConfig()
      const allFeeds = parseFeedList(cfg.feeds)
      if (allFeeds.length === 0) {
        report.errors.push('未配置任何有效的 RSS/Atom 订阅地址')
        return report
      }

      const filterSet = Array.isArray(params?.conversations) && params.conversations.length > 0
        ? new Set(params.conversations)
        : Array.isArray(params?.channels) && params.channels.length > 0
          ? new Set(params.channels)
          : null

      const maxItems = Math.min(200, Math.max(1, Number(cfg.max_items_per_feed) || 30))
      const rawTag = typeof cfg.default_tag === 'string' && cfg.default_tag.trim() ? cfg.default_tag.trim() : '#订阅'
      const tag = rawTag.startsWith('#') ? rawTag : `#${rawTag}`
      const userAgent = typeof cfg.user_agent === 'string' ? cfg.user_agent.trim() : ''
      const token = await ctx.secrets.get('bearer_token')
      const cutoffMs = resolveCutoffMs(params)

      for (const feed of allFeeds) {
        if (signal?.aborted) {
          report.cancelled = true
          break
        }
        const feedHash = sha16(feed.url)
        const cursorKey = `feed:${feedHash}`
        try {
          const xml = await fetchXml(feed.url, token, userAgent, signal)
          const parsed = parseFeedXml(xml, feed.label || new URL(feed.url).hostname)
          const channelName = feed.label || parsed.feedTitle

          if (filterSet && !filterSet.has(channelName) && !filterSet.has(feed.url)) {
            continue
          }
          report.conversations += 1

          const prevRaw = await ctx.cursors.get(cursorKey)
          let seenIds = []
          if (prevRaw) {
            try {
              const obj = JSON.parse(prevRaw)
              if (Array.isArray(obj.seenIds)) seenIds = obj.seenIds.filter(x => typeof x === 'string')
            } catch {
              seenIds = []
            }
          }
          const seenSet = new Set(seenIds)

          /** @type {IngestEventInput[]} */
          const batch = []
          const newSeen = [...seenIds]

          for (const item of parsed.items.slice(0, maxItems)) {
            const itemMs = Date.parse(item.publishedAt)
            if (cutoffMs !== null && Number.isFinite(itemMs) && itemMs < cutoffMs) {
              report.skipped += 1
              continue
            }
            const extId = `rss:${feedHash}:${sha16(item.id)}`
            if (seenSet.has(extId)) {
              report.skipped += 1
              continue
            }
            const parts = [`# ${item.title}`]
            if (item.link) parts.push(`来源链接：${item.link}`)
            if (item.body) parts.push('', item.body)
            const contentText = truncateText(parts.join('\n'), MAX_CONTENT_CHARS)

            batch.push({
              external_id: extId,
              source_type: SOURCE_ID,
              source_channel: channelName,
              canonical_channel: feed.url,
              sender: item.author || channelName,
              content_text: contentText,
              tags: [tag],
              occurred_at: item.publishedAt,
              content_kind: 'document',
              metadata: JSON.stringify({
                title: item.title,
                url: item.link || null,
                feed_url: feed.url,
              }),
            })
            seenSet.add(extId)
            newSeen.push(extId)
          }

          if (batch.length > 0) {
            const res = await ctx.ingest(batch, { mode: 'append' })
            report.inserted += res.inserted
            report.skipped += res.skipped
            report.redacted += res.redacted
            report.self_skipped += res.self_skipped
          }

          await ctx.cursors.set(
            cursorKey,
            JSON.stringify({
              feedUrl: feed.url,
              channel: channelName,
              lastSyncAt: new Date().toISOString(),
              seenIds: newSeen.slice(-MAX_SEEN_IDS),
            }),
          )

          onProgress({
            conversation: channelName,
            message: `已同步 ${channelName}（新增 ${batch.length} 篇）`,
            inserted: report.inserted,
            skipped: report.skipped,
          })
        } catch (err) {
          report.errors.push(`${feed.label || feed.url}: ${err instanceof Error ? err.message : String(err)}`)
        }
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
        return { message: `已清空 ${count} 条订阅源增量游标`, refreshStatus: true }
      }
      if (actionId === 'test_feeds') {
        const cfg = await ctx.config.pluginConfig()
        const feeds = parseFeedList(cfg.feeds)
        if (feeds.length === 0) throw new Error('请先保存至少一个 RSS/Atom 订阅地址')
        const token = await ctx.secrets.get('bearer_token')
        const ua = typeof cfg.user_agent === 'string' ? cfg.user_agent.trim() : ''
        const results = []
        for (const f of feeds.slice(0, 5)) {
          const xml = await fetchXml(f.url, token, ua)
          const parsed = parseFeedXml(xml, f.label || f.url)
          results.push(`${f.label || parsed.feedTitle}(${parsed.items.length}篇)`)
        }
        return {
          message: `测试通过：${results.join('、')}${feeds.length > 5 ? ` 等共 ${feeds.length} 个源` : ''}`,
          refreshStatus: true,
        }
      }
      throw new Error(`未知操作：${actionId}`)
    },
  }
}

/** @param {MirroCordisContext} ctx */
export function apply(ctx) {
  ctx.effect(() => ctx.mirro.sources.register(createRssFeedPlugin()), name)
}
