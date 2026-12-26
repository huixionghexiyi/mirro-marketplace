/**
 * Template: Schema-UI Data Source Plugin for Mirro DSH.
 * Copy this folder to `sources/<your-id>/`, replace `example_source`, implement `pull()`,
 * register in `mirro-marketplace.json`, and run `npm run check`.
 */
/** @typedef {import('../../../sdk/mirro-sdk.d.ts').MirroCordisContext} MirroCordisContext */
/** @typedef {import('../../../sdk/mirro-sdk.d.ts').MirroSourcePlugin} MirroSourcePlugin */

export const name = 'mirro-source-example'
export const inject = ['mirro']
export const SOURCE_ID = 'example_source'

/** @returns {MirroSourcePlugin} */
export function createExampleSourcePlugin() {
  return {
    id: SOURCE_ID,
    pkg: '@mirro-community/source-example',
    version: '0.1.0',
    title: '示例数据源',
    description: '在此填写一句话说明：采集什么内容、是否增量。',
    badge: 'EX',
    accentColor: '#007AFF',
    category: 'custom',
    defaultTag: '#示例',
    capabilities: ['pull', 'time_range'],
    ui: { mode: 'schema' },
    configSchema: [
      {
        key: 'endpoint_url',
        label: '接口地址',
        type: 'string',
        placeholder: 'https://api.example.com/v1/items',
        required: true,
      },
      {
        key: 'api_token',
        label: 'API Token',
        type: 'secret',
        description: '将安全存储于本机隔离凭据，不写入 memory.db。',
      },
      {
        key: 'max_items',
        label: '单次拉取上限',
        type: 'number',
        default: 50,
      },
    ],
    actions: [
      { id: 'test_connection', label: '测试连接', variant: 'primary' },
      { id: 'reset_cursor', label: '重置游标', variant: 'danger' },
    ],

    async status(ctx) {
      const cfg = await ctx.config.pluginConfig()
      const endpoint = typeof cfg.endpoint_url === 'string' ? cfg.endpoint_url.trim() : ''
      if (!endpoint) {
        return {
          source: SOURCE_ID,
          id: `${SOURCE_ID}/default`,
          title: '示例数据源',
          readiness: { state: 'not_configured', message: '请先填写接口地址' },
        }
      }
      const hasToken = await ctx.secrets.has('api_token')
      return {
        source: SOURCE_ID,
        id: `${SOURCE_ID}/default`,
        title: '示例数据源',
        readiness: { state: 'ready', message: hasToken ? '已配置端点与 Token' : '已配置端点（无 Token）' },
        version: '0.1.0',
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
      const endpoint = typeof cfg.endpoint_url === 'string' ? cfg.endpoint_url.trim() : ''
      if (!endpoint) {
        report.errors.push('未配置 endpoint_url')
        return report
      }
      if (signal?.aborted) {
        report.cancelled = true
        return report
      }

      const token = await ctx.secrets.get('api_token')
      const cursor = await ctx.cursors.get('main')

      onProgress({ conversation: '默认通道', message: '正在拉取示例数据…', inserted: 0, skipped: 0 })

      // TODO: Replace with real fetch/read logic, respecting `signal`, `params.since`, and `cursor`.
      void token
      void params
      void cursor

      return report
    },

    async invokeAction(ctx, actionId) {
      if (actionId === 'reset_cursor') {
        await ctx.cursors.delete('main')
        return { message: '已重置同步游标', refreshStatus: true }
      }
      if (actionId === 'test_connection') {
        const st = await this.status(ctx)
        return { message: `连接状态：${st.readiness?.state ?? 'unknown'}`, refreshStatus: true }
      }
      throw new Error(`未知操作：${actionId}`)
    },
  }
}

/** @param {MirroCordisContext} ctx */
export function apply(ctx) {
  ctx.effect(() => ctx.mirro.sources.register(createExampleSourcePlugin()), name)
}
