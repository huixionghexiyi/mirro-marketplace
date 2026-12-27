/**
 * Offline unit tests for reference Data Source Collectors in `sources/`.
 * Uses Node.js built-in `node:test` and `node:assert/strict` (zero dependencies).
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import net from 'node:net'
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
} from '../sources/gmail/lib/index.js'
import {
  GmailImapClient,
  decodeModifiedUtf7,
  decodeRfc2047,
  decodeRfc2231Value,
  gmailDecimalIdToHex,
  parseImapSexps,
  walkBodyStructure,
} from '../sources/gmail/lib/imap-client.js'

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

test('gmail: multi-account IMAP, auto-downloads <=10MB files via BODY.PEEK, skips oversized files with on-demand download RPC', async () => {
  const registered = []
  applyGmail({
    mirro: { sources: { register(p) { registered.push(p); return () => {} } } },
    effect(fn) { return fn() },
  })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].id, 'gmail')

  // Unit checks for MIME/IMAP decoders
  assert.equal(decodeModifiedUtf7('&XfJT0ZAB-'), '已发送')
  assert.equal(decodeModifiedUtf7('&XeVPXA-'), '工作')
  assert.equal(decodeRfc2047('=?UTF-8?B?UTQg5p625p6E6K+E5a6h?='), 'Q4 架构评审')
  assert.equal(decodeRfc2231Value("UTF-8''%E6%8A%A5%E5%91%8A.pdf"), '报告.pdf')
  assert.equal(gmailDecimalIdToHex('1804923819201928371'), BigInt('1804923819201928371').toString(16))

  const parsedSexp = parseImapSexps(
    '(UID 42 BODY[HEADER.FIELDS (SUBJECT FROM)] \x00LIT0\x00 BODY[1.1] \x00LIT1\x00)',
    [Buffer.from('Subject: Hello\r\n'), Buffer.from('World')],
  )
  assert.equal(parsedSexp[0][0], 'UID')
  assert.equal(parsedSexp[0][1], 42)
  assert.equal(parsedSexp[0][2], 'BODY[HEADER.FIELDS (SUBJECT FROM)]')
  assert.equal(parsedSexp[0][3].toString('utf8'), 'Subject: Hello\r\n')

  const bsSample = parseImapSexps(
    '((("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" 64 2 NIL NIL NIL)("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "7BIT" 80 2 NIL NIL NIL) "ALTERNATIVE")("IMAGE" "PNG" ("NAME" "small.png") NIL NIL "BASE64" 32 NIL ("INLINE" ("FILENAME" "small.png")))("IMAGE" "JPEG" ("NAME" "huge.jpg") NIL NIL "BASE64" 12000000 NIL ("ATTACHMENT" ("FILENAME" "huge.jpg")))("APPLICATION" "PDF" NIL NIL NIL "BASE64" 4000000 NIL ("ATTACHMENT" ("FILENAME*" "UTF-8\'\'%E6%8A%A5%E5%91%8A.pdf")))("APPLICATION" "ZIP" NIL NIL NIL "BASE64" 25000000 NIL ("ATTACHMENT" ("FILENAME" "archive.zip"))) "MIXED")',
  )[0]
  const walked = walkBodyStructure(bsSample)
  assert.equal(walked.plainParts[0].section, '1.1')
  assert.equal(walked.htmlParts[0].section, '1.2')
  assert.equal(walked.images.length, 2)
  assert.equal(walked.files.length, 2)
  assert.equal(walked.files[0].filename, '报告.pdf')
  assert.equal(walked.files[1].filename, 'archive.zip')

  // Real local TCP mock Gmail IMAP server supporting 2 distinct accounts
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  const pngB64 = pngBytes.toString('base64')
  const pdfB64 = Buffer.from('%PDF-1.4 mock report content', 'utf8').toString('base64')
  const zipB64 = Buffer.from('PK\x03\x04mock-zip-ondemand', 'utf8').toString('base64')
  const bodyB64 = Buffer.from('你好团队，请查看架构小图与完整 PDF 报告。', 'utf8').toString('base64')
  const rawHdr = Buffer.from(
    'Subject: =?UTF-8?B?UTQg5p625p6E6K+E5a6h?=\r\nFrom: =?UTF-8?B?5byg5LiJ?= <zhang@example.com>\r\nTo: work@gmail.com\r\nDate: Sat, 26 Dec 2026 12:00:00 +0800\r\n\r\n',
    'utf8',
  )
  const rawHdr2 = Buffer.from(
    'Subject: Personal Bill\r\nFrom: Bank <bill@bank.com>\r\nTo: life@gmail.com\r\nDate: Sat, 26 Dec 2026 13:00:00 +0800\r\n\r\n',
    'utf8',
  )
  const fetchedCommands = []

  const server = net.createServer(sock => {
    sock.write('* OK Gimap ready for requests\r\n')
    let buf = ''
    let authedUser = ''
    sock.on('data', chunk => {
      buf += chunk.toString('utf8')
      while (buf.includes('\r\n')) {
        const idx = buf.indexOf('\r\n')
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        const sp = line.indexOf(' ')
        const tag = line.slice(0, sp)
        const cmd = line.slice(sp + 1)

        if (cmd.startsWith('AUTHENTICATE PLAIN ')) {
          const decoded = Buffer.from(cmd.slice('AUTHENTICATE PLAIN '.length), 'base64').toString('utf8')
          if (decoded === '\0work@gmail.com\0abcd1234efgh5678') {
            authedUser = 'work@gmail.com'
            sock.write(`${tag} OK work@gmail.com authenticated\r\n`)
          } else if (decoded === '\0life@gmail.com\0wxyz9876mnop5432') {
            authedUser = 'life@gmail.com'
            sock.write(`${tag} OK life@gmail.com authenticated\r\n`)
          } else {
            sock.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`)
          }
        } else if (cmd.startsWith('LIST ')) {
          sock.write('* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"\r\n')
          sock.write(`${tag} OK Success\r\n`)
        } else if (cmd.startsWith('EXAMINE ')) {
          sock.write(`* ${authedUser === 'work@gmail.com' ? 128 : 45} EXISTS\r\n`)
          sock.write(`${tag} OK [READ-ONLY] [Gmail]/All Mail selected.\r\n`)
        } else if (cmd.startsWith('UID SEARCH ')) {
          sock.write(`* SEARCH ${authedUser === 'work@gmail.com' ? 42 : 99}\r\n`)
          sock.write(`${tag} OK SEARCH completed\r\n`)
        } else if (cmd.includes('BODYSTRUCTURE')) {
          if (authedUser === 'work@gmail.com') {
            sock.write(
              '* 1 FETCH (UID 42 INTERNALDATE "26-Dec-2026 12:00:00 +0800" X-GM-MSGID 1804923819201928371 X-GM-THRID 1804923819201928999 X-GM-LABELS ("\\\\Inbox" "\\\\Important" "&XeVPXA-") BODYSTRUCTURE ((("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" 64 2 NIL NIL NIL)("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "7BIT" 80 2 NIL NIL NIL) "ALTERNATIVE")("IMAGE" "PNG" ("NAME" "small.png") NIL NIL "BASE64" 32 NIL ("INLINE" ("FILENAME" "small.png")))("IMAGE" "JPEG" ("NAME" "huge.jpg") NIL NIL "BASE64" 12000000 NIL ("ATTACHMENT" ("FILENAME" "huge.jpg")))("APPLICATION" "PDF" NIL NIL NIL "BASE64" 4000000 NIL ("ATTACHMENT" ("FILENAME*" "UTF-8\'\'%E6%8A%A5%E5%91%8A.pdf")))("APPLICATION" "ZIP" NIL NIL NIL "BASE64" 25000000 NIL ("ATTACHMENT" ("FILENAME" "archive.zip"))) "MIXED"))\r\n',
            )
          } else {
            sock.write(
              '* 1 FETCH (UID 99 INTERNALDATE "26-Dec-2026 13:00:00 +0800" X-GM-MSGID 1804923819201929999 X-GM-THRID 1804923819201929998 X-GM-LABELS ("\\\\Inbox") BODYSTRUCTURE ("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" 32 1 NIL NIL NIL))\r\n',
            )
          }
          sock.write(`${tag} OK Success\r\n`)
        } else if (cmd.startsWith('UID FETCH 42 (')) {
          fetchedCommands.push(cmd)
          if (cmd.includes('BODY.PEEK[5]')) {
            const zipBuf = Buffer.from(zipB64, 'ascii')
            sock.write(`* 1 FETCH (UID 42 BODY[HEADER.FIELDS (SUBJECT FROM TO CC DATE)] {${rawHdr.length}}\r\n`)
            sock.write(rawHdr)
            sock.write(` BODY[5] {${zipBuf.length}}\r\n`)
            sock.write(zipBuf)
            sock.write(')\r\n')
          } else {
            const bodyBuf = Buffer.from(bodyB64, 'ascii')
            const imgBuf = Buffer.from(pngB64, 'ascii')
            const pdfBuf = Buffer.from(pdfB64, 'ascii')
            sock.write(`* 1 FETCH (UID 42 BODY[HEADER.FIELDS (SUBJECT FROM TO CC DATE)] {${rawHdr.length}}\r\n`)
            sock.write(rawHdr)
            sock.write(` BODY[1.1] {${bodyBuf.length}}\r\n`)
            sock.write(bodyBuf)
            sock.write(` BODY[2] {${imgBuf.length}}\r\n`)
            sock.write(imgBuf)
            sock.write(` BODY[4] {${pdfBuf.length}}\r\n`)
            sock.write(pdfBuf)
            sock.write(')\r\n')
          }
          sock.write(`${tag} OK Success\r\n`)
        } else if (cmd.startsWith('UID FETCH 99 (')) {
          const bodyBuf = Buffer.from(Buffer.from('Your December statement is ready.', 'utf8').toString('base64'), 'ascii')
          sock.write(`* 1 FETCH (UID 99 BODY[HEADER.FIELDS (SUBJECT FROM TO CC DATE)] {${rawHdr2.length}}\r\n`)
          sock.write(rawHdr2)
          sock.write(` BODY[1] {${bodyBuf.length}}\r\n`)
          sock.write(bodyBuf)
          sock.write(')\r\n')
          sock.write(`${tag} OK Success\r\n`)
        } else if (cmd.startsWith('LOGOUT')) {
          sock.write('* BYE LOGOUT Requested\r\n')
          sock.write(`${tag} OK 73 good day\r\n`)
          sock.end()
        } else {
          sock.write(`${tag} BAD Unknown command\r\n`)
        }
      }
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const tmp = mkdtempSync(join(tmpdir(), 'mirro-gmail-imap-test-'))

  try {
    const plugin = createGmailPlugin({
      imapConnect: async () => {
        const sock = await new Promise((resolve, reject) => {
          const s = net.connect({ host: '127.0.0.1', port }, () => resolve(s))
          s.on('error', reject)
        })
        return GmailImapClient.connect({ socket: sock })
      },
    })

    const mock = createMockSourceContext({ sourceId: 'gmail', root: tmp })
    let seenMediaPaths = []
    let appendedOnDemand = []
    const origIngest = mock.ctx.ingest
    mock.ctx.bridge.existingExternalIds = async (_src, ids) => ids.filter(id => mock.ingested.has(id))
    mock.ctx.bridge.getEventsByIds = async ids => {
      const list = [...mock.ingested.values()]
      return ids.map(id => list.find(e => e.external_id === id || e.id === id)).filter(Boolean)
    }
    mock.ctx.appendEventMedia = async (eventId, paths, meta) => {
      appendedOnDemand.push({ eventId, paths, meta })
      return { ok: true, media: [] }
    }
    mock.ctx.ingest = async (batch, opts) => {
      for (const ev of batch) seenMediaPaths.push(...(ev.media_paths ?? []))
      return origIngest(batch, opts)
    }

    // 1. Add TWO Gmail accounts (work + personal) with isolated secrets
    const st1 = await plugin.rpc.saveAccount(mock.ctx, {
      label: '工作邮箱',
      email: 'work@gmail.com',
      app_password: 'abcd 1234 efgh 5678',
      test_after_save: true,
    })
    assert.equal(st1.readiness.state, 'ready')
    assert.equal(st1.extra.accounts.length, 1)

    const st2 = await plugin.rpc.saveAccount(mock.ctx, {
      label: '个人生活',
      email: 'life@gmail.com',
      app_password: 'wxyz 9876 mnop 5432',
      test_after_save: true,
    })
    assert.equal(st2.readiness.state, 'ready')
    assert.equal(st2.extra.accounts.length, 2)

    // 2. Pull BOTH accounts (default download_files=true, max_file_mb=10)
    const r1 = await plugin.pull(mock.ctx, { days: 7 })
    assert.equal(r1.errors.length, 0)
    assert.equal(r1.inserted, 2)
    // small.png + <=10MB 报告.pdf downloaded; huge.jpg (12MB) and archive.zip (25MB) skipped!
    assert.equal(r1.media_saved, 2)
    assert.equal(seenMediaPaths.length, 2)
    assert.equal(fetchedCommands.length, 1)
    assert.ok(fetchedCommands[0].includes('BODY.PEEK[1.1]'))
    assert.ok(fetchedCommands[0].includes('BODY.PEEK[2]'))
    assert.ok(!fetchedCommands[0].includes('BODY.PEEK[3]')) // huge.jpg skipped
    assert.ok(fetchedCommands[0].includes('BODY.PEEK[4]')) // <=10MB 报告.pdf fetched!
    assert.ok(!fetchedCommands[0].includes('BODY.PEEK[5]')) // 25MB archive.zip skipped!

    const events = [...mock.ingested.values()]
    const workEv = events.find(e => e.account_uid === 'work@gmail.com')
    const lifeEv = events.find(e => e.account_uid === 'life@gmail.com')
    assert.ok(workEv && lifeEv)
    assert.equal(workEv.source_channel, '工作邮箱 · 重要邮件')
    assert.equal(lifeEv.source_channel, '个人生活 · 收件箱')

    const meta = JSON.parse(workEv.metadata)
    assert.equal(meta.attachments.length, 2)
    const savedPdf = meta.attachments.find(a => a.name === '报告.pdf')
    const skippedZip = meta.attachments.find(a => a.name === 'archive.zip')
    assert.equal(savedPdf.status, 'saved')
    assert.ok(savedPdf.media_hash && savedPdf.media_hash.length === 64)
    assert.equal(skippedZip.status, 'skipped_size')
    assert.equal(skippedZip.download_action.method, 'downloadAttachment')

    // 3. On-demand download of the 25MB archive.zip via generic download_action RPC
    const dlRes = await plugin.rpc.downloadAttachment(mock.ctx, {
      ...skippedZip.download_action.params,
      event_id: workEv.external_id,
    })
    assert.equal(dlRes.ok, true)
    assert.equal(dlRes.filename, 'archive.zip')
    assert.equal(appendedOnDemand.length, 1)
    const updatedMeta = JSON.parse(appendedOnDemand[0].meta)
    assert.equal(updatedMeta.attachments.find(a => a.name === 'archive.zip').status, 'saved')
  } finally {
    server.close()
    rmSync(tmp, { recursive: true, force: true })
  }
})
