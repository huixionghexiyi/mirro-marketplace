/**
 * Public Mirro Plugin & Rule TypeScript Contract (mirrors `@mirro/sdk` v0.1).
 *
 * Community plugins in this marketplace SHOULD import types ONLY (`import type`)
 * from this file (or copy relevant JSDoc types) and NEVER add `@mirro/sdk` or
 * `@mirro/dsh-core` to `dependencies` or `peerDependencies`, because those
 * packages are internal to Mirro.app and not published on public npm.
 */

export type Disposer = () => void

export type IngestMode = 'append' | 'upsert'

export type MirroSourceCapability =
  | 'pull'
  | 'watch'
  | 'webhook'
  | 'manual_import'
  | 'conversations'
  | 'detect_me'
  | 'media'
  | 'time_range'
  | 'reconcile_names'

export type MirroSourceCategory =
  | 'im'
  | 'agent'
  | 'mail'
  | 'feed'
  | 'docs'
  | 'dev'
  | 'custom'

export interface IngestEventInput {
  id?: string
  /** Stable per-source unique ID used for idempotent dedup & upsert. Strongly recommended. */
  external_id?: string
  source_type?: string
  /** Human-readable conversation / feed / folder / project channel name. */
  source_channel?: string
  sender?: string
  content_text: string
  media_paths?: string[]
  tags?: string[]
  /** RFC3339 / ISO-8601 timestamp (e.g. `2026-12-26T10:30:00+08:00` or UTC `Z`). */
  occurred_at?: string
  /** JSON-encoded structured metadata string. */
  metadata?: string
  /** Stable internal channel ID unaffected by user renames (e.g. feed URL, chat ID). */
  canonical_channel?: string
  account_uid?: string
  sender_id?: string
  same_bucket_seq?: number
  media_quality_hint?: number
  content_kind?: 'message' | 'document' | 'email' | 'issue' | 'event' | (string & {})
  sub_group?: string
}

export interface IngestBatchResult {
  inserted_ids: string[]
  inserted: number
  updated?: number
  skipped: number
  redacted: number
  self_skipped: number
}

export interface ConversationRef {
  kind: 'group' | 'direct' | 'project'
  key: string
  title: string
  enabled?: boolean
}

export interface ConversationCandidate extends ConversationRef {
  subtitle?: string | null
}

export interface SourceConfigRecord {
  connector: string
  conversations: ConversationRef[]
  enabled?: boolean | null
  plugin_config?: Record<string, unknown> | null
}

export interface SavedMediaResult {
  hash: string
  local_path: string
  mime_type: string
  size_bytes: number
  pointer: string
}

export interface ContactAvatarEntry {
  source_type: string
  sender_id: string
  display_name: string
  media_hash: string
  local_path: string
  updated_at: string
}

export interface PullParams {
  source?: string
  days?: number
  first_window_days?: number | null
  since?: string
  until?: string
  all?: boolean
  channels?: string[]
  conversations?: string[]
}

export interface PullProgress {
  conversation?: string | null
  message: string
  inserted: number
  skipped: number
}

export interface PullReport {
  conversations: number
  inserted: number
  updated?: number
  skipped: number
  media_saved: number
  media_failed: number
  redacted: number
  self_skipped: number
  files_scanned?: number
  cancelled?: boolean
  errors: string[]
}

export interface ConnectorStatus {
  source: string
  id: string
  title: string
  readiness:
    | { state: 'ready'; message?: string }
    | { state: 'not_configured'; message?: string }
    | { state: 'tool_missing'; message?: string }
    | { state: 'not_logged_in'; message?: string }
    | { state: 'error'; message: string }
    | Record<string, unknown>
  version?: string | null
  conversations?: unknown[]
  setup?: unknown
  extra?: Record<string, unknown>
}

export interface SourceConfigField {
  key: string
  label: string
  type: 'string' | 'textarea' | 'secret' | 'boolean' | 'select' | 'number'
  description?: string
  placeholder?: string
  required?: boolean
  default?: string | number | boolean
  options?: Array<string | { value: string; label: string }>
}

export interface SourceActionSpec {
  id: string
  label: string
  description?: string
  variant?: 'default' | 'primary' | 'danger'
}

export type MirroSourceUiSpec =
  | { mode: 'custom'; uiDir: string; entry?: string }
  | { mode: 'schema' }

export interface MirroSourceHooks {
  readonly signal: AbortSignal
  onProgress(progress: PullProgress): void
  emitEvent(type: string, payload: unknown): void
}

export interface MirroSourceWebhookRequest {
  method: string
  headers: Record<string, string | string[] | undefined>
  query: Record<string, string>
  body: unknown
  rawBody: string
}

export interface MirroSourceContext {
  readonly sourceId: string
  /** Path to user's `~/mirro-memory` workspace root. */
  readonly root: string
  /** Plugin-private persistent directory under `<DSH_HOME>/plugin-data/<sourceId>`. */
  readonly dataDir: string
  /** Loopback OAuth callback URL when host HTTP server is active. */
  readonly oauthCallbackUrl?: string
  /** Low-level Mirro bridge (prefer typed helpers below whenever possible). */
  readonly bridge: Record<string, (...args: unknown[]) => Promise<unknown>>
  /** Append or upsert events into Mirro's SQLite ledger. */
  ingest(events: IngestEventInput[], opts?: { mode?: IngestMode }): Promise<IngestBatchResult>
  /** Batch-update historical channel names / sender display names after renames. */
  reconcileChannel(params: {
    channel_renames?: Array<[string, string]>
    sender_map?: Record<string, string>
  }): Promise<{ updated: number }>
  /** Save local file or base64 payload into Mirro's SHA-256 deduplicated media store. */
  saveMedia(input: {
    local_path?: string
    base64?: string
    filename?: string
    mime_type?: string
  }): Promise<SavedMediaResult>
  /** Append on-demand downloaded media onto an existing event and optionally update its metadata JSON. */
  appendEventMedia(
    eventId: string,
    mediaPaths: string[],
    metadata?: string,
  ): Promise<{ ok: boolean; media: Array<{ hash: string; mime_type: string; size_bytes: number; local_path: string }> }>
  /** Generic contact avatar center (auto-rendered in Signal Stream, Person cards, and Relation Graph). */
  readonly avatars: {
    set(input: {
      senderId: string
      displayName?: string
      localPath?: string
      base64?: string
      filename?: string
      mimeType?: string
    }): Promise<ContactAvatarEntry>
    list(): Promise<ContactAvatarEntry[]>
  }
  readonly cursors: {
    get(key: string): Promise<string | null>
    set(key: string, value: string): Promise<void>
    list(): Promise<Record<string, string>>
    delete(key: string): Promise<void>
  }
  readonly config: {
    get(): Promise<SourceConfigRecord>
    set(patch: {
      connector?: string
      enabled?: boolean
      plugin_config?: Record<string, unknown>
      conversations?: ConversationRef[]
    }): Promise<SourceConfigRecord>
    pluginConfig<T = Record<string, unknown>>(): Promise<T>
    savePluginConfig(patch: Record<string, unknown>): Promise<SourceConfigRecord>
    conversations(): Promise<ConversationRef[]>
    saveConversations(convs: ConversationRef[]): Promise<SourceConfigRecord>
    me(): Promise<string | null>
    setMe(name: string | null): Promise<void>
  }
  /** Isolated secret storage (`MIRRO_SRC_<ID>_<KEY>`). Never leaks to memory.db or UI. */
  readonly secrets: {
    get(key: string): Promise<string | null>
    set(key: string, value: string): Promise<void>
    has(key: string): Promise<boolean>
    unset(key: string): Promise<void>
  }
  emitEvent(type: string, payload: unknown): void
}

export interface MirroSourcePlugin {
  readonly id: string
  readonly pkg?: string
  readonly version?: string
  readonly title: string
  readonly description?: string
  readonly badge?: string
  readonly accentColor?: string
  readonly category?: MirroSourceCategory
  readonly defaultTag?: string
  readonly capabilities: readonly MirroSourceCapability[]
  readonly ui?: MirroSourceUiSpec
  readonly configSchema?: readonly SourceConfigField[]
  readonly actions?: readonly SourceActionSpec[]
  status?(ctx: MirroSourceContext, opts?: { force?: boolean }): Promise<ConnectorStatus>
  pull?(
    ctx: MirroSourceContext,
    params?: PullParams,
    signalOrHooks?: AbortSignal | MirroSourceHooks,
  ): Promise<PullReport>
  watch?(ctx: MirroSourceContext, signal: AbortSignal): Promise<void>
  webhook?(
    ctx: MirroSourceContext,
    req: MirroSourceWebhookRequest,
  ): Promise<{ status?: number; body?: unknown }>
  oauthCallback?(
    ctx: MirroSourceContext,
    query: Record<string, string>,
  ): Promise<{ ok: boolean; message?: string }>
  searchConversations?(ctx: MirroSourceContext, query: string): Promise<ConversationCandidate[]>
  describeConversations?(
    ctx: MirroSourceContext,
    items: ConversationCandidate[],
  ): Promise<ConversationCandidate[]>
  detectMe?(ctx: MirroSourceContext): Promise<string | null>
  invokeAction?(
    ctx: MirroSourceContext,
    actionId: string,
    payload?: unknown,
  ): Promise<{ message?: string; refreshStatus?: boolean; data?: unknown }>
  rpc?: Record<
    string,
    (
      ctx: MirroSourceContext,
      params: Record<string, unknown>,
      hooks: MirroSourceHooks,
    ) => Promise<unknown>
  >
}

export interface NormalizedAgentTurn {
  external_id: string
  session_id: string
  project?: string
  title?: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content_text: string
  occurred_at: string
  metadata?: Record<string, unknown>
}

export interface AgentProviderDetection {
  detected: boolean
  session_files: number
  paths: string[]
}

export interface DeclarativeAgentProviderSpec {
  id: string
  title: string
  description?: string
  badge?: string
  accentColor?: string
  format: 'jsonl' | 'json'
  root_dir: string
  file_pattern?: string
  messages_path?: string
  role_path: string
  content_path: string
  time_path?: string
  project_path?: string
  session_id_path?: string
  user_roles?: string[]
  assistant_roles?: string[]
}

export interface AgentSessionProvider {
  readonly id: string
  readonly pkg?: string
  readonly version?: string
  readonly title: string
  readonly description?: string
  readonly badge?: string
  readonly accentColor?: string
  readonly origin?: 'official' | 'community' | 'local' | 'declarative'
  readonly defaultEnabled?: boolean
  readonly ui?: MirroSourceUiSpec
  readonly configSchema?: readonly SourceConfigField[]
  readonly actions?: readonly SourceActionSpec[]
  defaultDirs?(): string[]
  detect?(opts: {
    includeSubagents: boolean
    customPaths?: string[]
    providerConfig?: Record<string, unknown>
  }): Promise<AgentProviderDetection>
  discover?(): Promise<string[]>
  readIncremental?(
    cursor: string | undefined,
    signal?: AbortSignal,
  ): Promise<{ turns: NormalizedAgentTurn[]; nextCursor?: string }>
  invokeAction?(
    ctx: MirroSourceContext,
    actionId: string,
    payload?: unknown,
    providerConfig?: Record<string, unknown>,
  ): Promise<{ message?: string; refreshStatus?: boolean; data?: unknown }>
  rpc?: Record<
    string,
    (
      ctx: MirroSourceContext,
      params: Record<string, unknown>,
      providerConfig: Record<string, unknown>,
    ) => Promise<unknown>
  >
}

/** Cordis Context shape injected into Mirro DSH plugin `apply(ctx)`. */
export interface MirroCordisContext {
  mirro: {
    readonly root: string
    sources: {
      register(plugin: MirroSourcePlugin): Disposer
      list(): MirroSourcePlugin[]
      get(id: string): MirroSourcePlugin | undefined
    }
    agentSessions: {
      register(provider: AgentSessionProvider): Disposer
      list(): AgentSessionProvider[]
      get(id: string): AgentSessionProvider | undefined
    }
  }
  effect(callback: () => Disposer | void, label?: string): Disposer
}
