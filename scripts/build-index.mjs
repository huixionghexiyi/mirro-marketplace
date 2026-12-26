#!/usr/bin/env node
/**
 * Refreshes SHA-256 digests for all in-repo `file` deliveries (declarative specs & task `.md` rules)
 * and updates `updatedAt` in `mirro-marketplace.json`.
 *
 * Usage:
 *   node scripts/build-index.mjs           # update hashes in place
 *   node scripts/build-index.mjs --check   # exit non-zero if hashes are stale
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST_PATH = join(ROOT, 'mirro-marketplace.json')
const checkOnly = process.argv.includes('--check')

const raw = readFileSync(MANIFEST_PATH, 'utf8')
const manifest = JSON.parse(raw)
let changed = false

function refreshFileDelivery(list, kind) {
  for (const item of list ?? []) {
    if (item?.delivery?.type !== 'file' || !item.delivery.path) continue
    const abs = join(ROOT, item.delivery.path)
    if (!existsSync(abs)) {
      console.error(`❌ 缺失文件 (${kind}:${item.id}): ${item.delivery.path}`)
      process.exit(1)
    }
    const digest = createHash('sha256').update(readFileSync(abs)).digest('hex')
    if (item.delivery.sha256 !== digest) {
      console.log(`↻ 更新 sha256 [${kind}:${item.id}] ${item.delivery.path} -> ${digest.slice(0, 12)}…`)
      item.delivery.sha256 = digest
      changed = true
    }
  }
}

refreshFileDelivery(manifest.declarative, 'declarative')
refreshFileDelivery(manifest.tasks, 'task')

if (checkOnly) {
  if (changed) {
    console.error('❌ mirro-marketplace.json 中的 sha256 已过期，请运行 `npm run build-index` 后再提交。')
    process.exit(1)
  }
  console.log('✅ 所有文件摘要均为最新。')
  process.exit(0)
}

if (changed) {
  manifest.updatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  console.log('✅ 已更新 mirro-marketplace.json')
} else {
  console.log('✅ mirro-marketplace.json 无需更新。')
}
