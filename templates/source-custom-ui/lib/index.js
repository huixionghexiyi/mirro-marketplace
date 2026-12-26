import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'mirro-source-custom-ui-example'
export const inject = ['mirro']
export const SOURCE_ID = 'custom_ui_example'

function locateUiDir() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'ui')
}

export function createCustomUiPlugin(uiDir = locateUiDir()) {
  return {
    id: SOURCE_ID,
    pkg: '@mirro-community/source-custom-ui-example',
    version: '0.1.0',
    title: '自定义 UI 示例',
    description: '演示如何通过 MirroPluginUI SDK 在沙盒 iframe 中调用插件 RPC。',
    badge: 'UI',
    accentColor: '#AF52DE',
    category: 'custom',
    capabilities: ['pull'],
    ui: { mode: 'custom', uiDir, entry: 'index.html' },
    async status(ctx) {
      const cfg = await ctx.config.pluginConfig()
      return {
        source: SOURCE_ID,
        id: `${SOURCE_ID}/default`,
        title: '自定义 UI 示例',
        readiness: { state: cfg.endpoint ? 'ready' : 'not_configured' },
        extra: { endpoint: cfg.endpoint ?? '' },
      }
    },
    async pull() {
      return {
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
    },
    rpc: {
      ping: async () => ({ ok: true, at: new Date().toISOString() }),
    },
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.mirro.sources.register(createCustomUiPlugin()), name)
}
