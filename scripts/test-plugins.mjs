/**
 * Offline unit tests for reference Data Source Collectors in `sources/`.
 * Uses Node.js built-in `node:test` and `node:assert/strict` (zero dependencies).
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  apply as applyRss,
  createRssFeedPlugin,
  parseFeedList,
  parseFeedXml,
} from '../sources/rss-feed/lib/index.js'
import {
  apply as applyMd,
  createLocalMarkdownPlugin,
  parseMarkdownNote,
} from '../sources/local-markdown/lib/index.js'
import {
  apply as applyGmail,
  createGmailPlugin,
  parseGmailMessage,
  parseGoogleCredentialsInput,
} from '../sources/gmail/lib/index.js'

function createMockSourceContext({ sourceId, root, pluginConfig = {}, secrets = {} }) {
  const cursors = new Map()
  const secretMap = new Map(Object.entries(secrets))
  const ingested = new Map() // external_id -> event
  let configObj = { ...pluginConfig }

  return {
    ingested,
    cursors,
    ctx: {
      sourceId,
      root,
      dataDir: root,
      bridge: {},
      async ingest(batch, opts = {}) {
        const mode = opts.mode ?? 'append'
        let inserted = 0
        let updated = 0
        let skipped = 0
        for (const ev of batch) {
          const key = ev.external_id ?? `auto-${ingested.size}`
          if (ingested.has(key)) {
            if (mode === 'upsert') {
              ingested.set(key, ev)
              updated += 1
            } else {
              skipped += 1
            }
          } else {
            ingested.set(key, ev)
            inserted += 1
          }
        }
        return { inserted_ids: [], inserted, updated, skipped, redacted: 0, self_skipped: 0 }
      },
      async reconcileChannel() {
        return { updated: 0 }
      },
      async saveMedia() {
        return { hash: '', local_path: '', mime_type: '', size_bytes: 0, pointer: '' }
      },
      cursors: {
        async get(k) { return cursors.get(k) ?? null },
        async set(k, v) { cursors.set(k, v) },
        async list() { return Object.fromEntries(cursors) },
        async delete(k) { cursors.delete(k) },
      },
      config: {
        async get() { return { connector: sourceId, conversations: [], plugin_config: configObj } },
        async set(p) { if (p.plugin_config) configObj = { ...configObj, ...p.plugin_config }; return { connector: sourceId, conversations: [], plugin_config: configObj } },
        async pluginConfig() { return { ...configObj } },
        async savePluginConfig(p) { configObj = { ...configObj, ...p }; return { connector: sourceId, conversations: [], plugin_config: configObj } },
        async conversations() { return [] },
        async saveConversations() { return { connector: sourceId, conversations: [] } },
        async me() { return null },
        async setMe() {},
      },
      secrets: {
        async get(k) { return secretMap.get(k) ?? null },
        async set(k, v) { secretMap.set(k, v) },
        async has(k) { return secretMap.has(k) },
        async unset(k) { secretMap.delete(k) },
      },
      emitEvent() {},
    },
  }
}

test('rss-feed: parses RSS 2.0 and Atom XML and pulls incrementally without duplicates', async () => {
  const registered = []
  applyRss({
    mirro: { sources: { register(p) { registered.push(p); return () => {} } } },
    effect(fn) { return fn() },
  })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].id, 'rss_feed')

  const feeds = parseFeedList('# comment\nMy Blog | https://example.com/rss.xml\nhttps://example.com/atom.xml')
  assert.equal(feeds.length, 2)
  assert.equal(feeds[0].label, 'My Blog')

  const nowIso = new Date().toISOString()
  const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Example RSS</title>
    <item>
      <title><![CDATA[Hello &amp; Welcome]]></title>
      <link>https://example.com/p1</link>
      <guid>post-1</guid>
      <pubDate>${nowIso}</pubDate>
      <description><![CDATA[<p>First <b>post</b> body.</p>]]></description>
    </item>
  </channel></rss>`

  const atomXml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Example Atom</title>
    <entry>
      <id>tag:example.com,2026:e1</id>
      <title>Atom Release</title>
      <link rel="alternate" href="https://example.com/a1" />
      <updated>${nowIso}</updated>
      <author><name>Alice</name></author>
      <summary>Atom summary text.</summary>
    </entry>
  </feed>`

  const parsedRss = parseFeedXml(rssXml)
  assert.equal(parsedRss.items[0].title, 'Hello & Welcome')
  assert.equal(parsedRss.items[0].body, 'First post body.')

  const parsedAtom = parseFeedXml(atomXml)
  assert.equal(parsedAtom.items[0].author, 'Alice')
  assert.equal(parsedAtom.items[0].link, 'https://example.com/a1')

  const fakeFetch = async url => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    async text() { return url.includes('atom') ? atomXml : rssXml },
  })

  const plugin = createRssFeedPlugin(fakeFetch)
  const { ctx, ingested } = createMockSourceContext({
    sourceId: 'rss_feed',
    root: '/tmp/mirro-memory-mock',
    pluginConfig: { feeds: 'Tech RSS | https://example.com/rss.xml\nhttps://example.com/atom.xml' },
  })

  const st = await plugin.status(ctx)
  assert.equal(st.readiness.state, 'ready')

  const r1 = await plugin.pull(ctx, { days: 7 })
  assert.equal(r1.errors.length, 0)
  assert.equal(r1.inserted, 2)
  assert.equal(ingested.size, 2)

  // Second pull should skip everything via cursor
  const r2 = await plugin.pull(ctx, { days: 7 })
  assert.equal(r2.inserted, 0)
  assert.equal(r2.skipped, 2)

  // Action: test_feeds & reset_cursors
  const testRes = await plugin.invokeAction(ctx, 'test_feeds')
  assert.match(testRes.message, /测试通过/)
  const resetRes = await plugin.invokeAction(ctx, 'reset_cursors')
  assert.match(resetRes.message, /2 条/)
})

test('local-markdown: incrementally syncs notes, upserts edits, and blocks mirro-memory self-loop', async () => {
  const registered = []
  applyMd({
    mirro: { sources: { register(p) { registered.push(p); return () => {} } } },
    effect(fn) { return fn() },
  })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].id, 'local_markdown')

  const noteParsed = parseMarkdownNote('---\ntitle: 架构笔记\ntags: [架构, Mirro]\n---\n正文中包含 #排障 标签。', 'fallback')
  assert.equal(noteParsed.title, '架构笔记')
  assert.ok(noteParsed.tags.includes('#架构'))
  assert.ok(noteParsed.tags.includes('#排障'))

  const tmp = mkdtempSync(join(tmpdir(), 'mirro-md-test-'))
  try {
    const vault = join(tmp, 'vault')
    const mirroRoot = join(vault, 'mirro-memory')
    mkdirSync(join(vault, 'projects'), { recursive: true })
    mkdirSync(join(mirroRoot, 'cards'), { recursive: true })

    const noteFile = join(vault, 'projects', 'plan.md')
    writeFileSync(noteFile, '# 项目计划\n\n第一版内容 #计划\n', 'utf8')
    // Must be skipped because it is inside ctx.root (mirro-memory)
    writeFileSync(join(mirroRoot, 'cards', 'self.md'), '# Self Card\n\nShould never be ingested\n', 'utf8')

    const plugin = createLocalMarkdownPlugin()
    const { ctx, ingested } = createMockSourceContext({
      sourceId: 'local_markdown',
      root: mirroRoot,
      pluginConfig: { directories: vault },
    })

    const r1 = await plugin.pull(ctx, { days: 30 })
    assert.equal(r1.errors.length, 0)
    assert.equal(r1.inserted, 1)
    assert.equal(ingested.size, 1)
    const [firstEv] = [...ingested.values()]
    assert.equal(firstEv.source_channel, 'vault/projects')
    assert.match(firstEv.content_text, /第一版内容/)

    // Unchanged pull skips
    const r2 = await plugin.pull(ctx, { days: 30 })
    assert.equal(r2.inserted, 0)
    assert.equal(r2.updated, 0)
    assert.equal(r2.skipped, 1)

    // Edit note -> triggers upsert update in place
    writeFileSync(noteFile, '# 项目计划\n\n第二版更新内容 #计划\n', 'utf8')
    const future = new Date(Date.now() + 5000)
    utimesSync(noteFile, future, future)

    const r3 = await plugin.pull(ctx, { days: 30 })
    assert.equal(r3.updated, 1)
    assert.equal(ingested.size, 1)
    const [updatedEv] = [...ingested.values()]
    assert.match(updatedEv.content_text, /第二版更新内容/)

    const preview = await plugin.invokeAction(ctx, 'scan_preview')
    assert.match(preview.message, /共 1 篇/)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('gmail: downloads small images only, skips oversized images & non-image files while preserving original Gmail URL', async () => {
  const registered = []
  applyGmail({
    mirro: { sources: { register(p) { registered.push(p); return () => {} } } },
    effect(fn) { return fn() },
  })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].id, 'gmail')

  const cred = parseGoogleCredentialsInput(JSON.stringify({ installed: { client_id: 'cid-123', client_secret: 'sec-456' } }))
  assert.equal(cred.clientId, 'cid-123')
  assert.equal(cred.clientSecret, 'sec-456')

  const tmp = mkdtempSync(join(tmpdir(), 'mirro-gmail-test-'))
  try {
    const attachmentRequests = []
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const pngB64Url = pngBytes.toString('base64url')
    const plainB64Url = Buffer.from('Hi team, please review the Q4 slides and screenshot attached.', 'utf8').toString('base64url')

    const mockMessage = {
      id: '190abc999',
      threadId: '190thr888',
      internalDate: String(Date.now()),
      labelIds: ['INBOX', 'IMPORTANT'],
      payload: {
        mimeType: 'multipart/mixed',
        headers: [
          { name: 'Subject', value: 'Q4 架构评审材料' },
          { name: 'From', value: 'Alice Zhang <alice@example.com>' },
          { name: 'To', value: 'me@gmail.com' },
        ],
        parts: [
          {
            mimeType: 'text/plain',
            body: { size: 58, data: plainB64Url },
          },
          {
            mimeType: 'image/png',
            filename: 'diagram-small.png',
            body: { size: pngBytes.length, attachmentId: 'att-small-img' },
          },
          {
            mimeType: 'image/jpeg',
            filename: 'raw-photo-8mb.jpg',
            body: { size: 8 * 1024 * 1024, attachmentId: 'att-big-img' },
          },
          {
            mimeType: 'application/pdf',
            filename: 'Q4-slides.pdf',
            body: { size: 3500000, attachmentId: 'att-pdf-file' },
          },
          {
            mimeType: 'application/zip',
            filename: 'logs-archive.zip',
            body: { size: 12000, attachmentId: 'att-small-zip' },
          },
        ],
      },
    }

    const parsedPreview = parseGmailMessage(mockMessage, 'me@gmail.com')
    assert.equal(parsedPreview.images.length, 2)
    assert.equal(parsedPreview.files.length, 2)
    assert.ok(parsedPreview.gmailUrl.includes('190abc999'))

    const fakeHttp = async (urlStr) => {
      if (urlStr.includes('oauth2.googleapis.com/token')) {
        return { status: 200, headers: {}, text: JSON.stringify({ access_token: 'tok-abc', refresh_token: 'ref-xyz', expires_in: 3600 }) }
      }
      if (urlStr.endsWith('/profile')) {
        return { status: 200, headers: {}, text: JSON.stringify({ emailAddress: 'me@gmail.com', historyId: '4200' }) }
      }
      if (urlStr.includes('/messages?')) {
        return { status: 200, headers: {}, text: JSON.stringify({ messages: [{ id: '190abc999', threadId: '190thr888' }] }) }
      }
      if (urlStr.includes('/messages/190abc999?format=full')) {
        return { status: 200, headers: {}, text: JSON.stringify(mockMessage) }
      }
      if (urlStr.includes('/attachments/')) {
        attachmentRequests.push(urlStr)
        return { status: 200, headers: {}, text: JSON.stringify({ data: pngB64Url, size: pngBytes.length }) }
      }
      throw new Error('Unexpected URL: ' + urlStr)
    }

    const plugin = createGmailPlugin({ httpRequest: fakeHttp })
    const mock = createMockSourceContext({
      sourceId: 'gmail',
      root: tmp,
      pluginConfig: { client_id: 'cid-123', max_image_mb: 2 },
    })
    // Wire oauthCallbackUrl and existingExternalIds + capture media_paths existence during ingest
    let seenMediaPathsDuringIngest = []
    const origIngest = mock.ctx.ingest
    mock.ctx.oauthCallbackUrl = 'http://127.0.0.1:19480/mirro/api/sources/gmail/oauth/callback'
    mock.ctx.bridge.existingExternalIds = async (_src, ids) => ids.filter(id => mock.ingested.has(id))
    mock.ctx.ingest = async (batch, opts) => {
      for (const ev of batch) {
        seenMediaPathsDuringIngest.push(...(ev.media_paths ?? []))
      }
      return origIngest(batch, opts)
    }

    // 1. OAuth start + callback
    const authStart = await plugin.rpc.startAuth(mock.ctx)
    assert.ok(authStart.authUrl.includes('gmail.readonly'))
    const stateParam = new URL(authStart.authUrl).searchParams.get('state')
    const cbRes = await plugin.oauthCallback(mock.ctx, { code: 'auth-code-1', state: stateParam })
    assert.equal(cbRes.ok, true)
    assert.equal(await mock.ctx.secrets.get('refresh_token'), 'ref-xyz')

    // 2. Pull emails
    const r1 = await plugin.pull(mock.ctx, { days: 7 })
    assert.equal(r1.errors.length, 0)
    assert.equal(r1.inserted, 1)
    assert.equal(r1.media_saved, 1)

    // ONLY the small image attachment should have been downloaded; oversized image & PDF/ZIP must NEVER be fetched!
    assert.equal(attachmentRequests.length, 1)
    assert.ok(attachmentRequests[0].includes('att-small-img'))
    assert.equal(seenMediaPathsDuringIngest.length, 1)

    const [ev] = [...mock.ingested.values()]
    assert.equal(ev.content_kind, 'email')
    assert.equal(ev.source_channel, 'Gmail · 重要邮件')
    assert.equal(ev.sender, 'Alice Zhang')
    assert.equal(ev.sender_id, 'alice@example.com')
    assert.match(ev.content_text, /Q4 架构评审材料/)
    assert.match(ev.content_text, /https:\/\/mail\.google\.com\/mail\/u\/.*190abc999/)
    assert.match(ev.content_text, /raw-photo-8mb\.jpg/)
    assert.match(ev.content_text, /Q4-slides\.pdf/)
    assert.match(ev.content_text, /logs-archive\.zip/)

    const meta = JSON.parse(ev.metadata)
    assert.equal(meta.downloaded_images.length, 1)
    assert.equal(meta.skipped_images.length, 1)
    assert.equal(meta.file_attachments.length, 2)
    assert.equal(meta.file_attachments[0].original_url, meta.gmail_url)

    // 3. Second pull skips already-ingested message without calling Gmail get/attachments again
    const r2 = await plugin.pull(mock.ctx, { days: 7 })
    assert.equal(r2.inserted, 0)
    assert.equal(r2.skipped, 1)
    assert.equal(attachmentRequests.length, 1)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
