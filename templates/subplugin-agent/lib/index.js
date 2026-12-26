/**
 * Template: `agent_session` Second-Level Sub-Plugin.
 * Implementing `readIncremental()` automatically benefits from the parent Hub's
 * self-reference blocking, 7-pattern secret redaction, cursor storage, and dedup.
 */
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'mirro-agent-provider-example'
export const inject = ['mirro']
export const PROVIDER_ID = 'example_agent'

function defaultDir() {
  return join(homedir(), '.example-agent', 'sessions')
}

export function createExampleAgentProvider() {
  return {
    id: PROVIDER_ID,
    pkg: '@mirro-community/agent-provider-example',
    version: '0.1.0',
    title: 'Example Agent',
    description: '读取 ~/.example-agent/sessions 中的本地编码对话记录。',
    badge: 'EA',
    accentColor: '#5856D6',
    origin: 'community',
    defaultEnabled: true,
    ui: { mode: 'schema' },
    defaultDirs: () => [defaultDir()],
    async detect() {
      const dir = defaultDir()
      if (!existsSync(dir)) return { detected: false, session_files: 0, paths: [] }
      const files = readdirSync(dir).filter(f => f.endsWith('.json') || f.endsWith('.jsonl'))
      return { detected: files.length > 0, session_files: files.length, paths: [dir] }
    },
    async readIncremental(cursor, signal) {
      if (signal?.aborted) return { turns: [], nextCursor: cursor }
      // TODO: Read new records after `cursor` and return NormalizedAgentTurn[].
      return { turns: [], nextCursor: cursor }
    },
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.mirro.agentSessions.register(createExampleAgentProvider()), `mirro-agent-provider:${PROVIDER_ID}`)
}
