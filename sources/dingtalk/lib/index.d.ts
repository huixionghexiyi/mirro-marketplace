import { Context } from "@deepseek-ai/cordis";
/** Mirro domain models matching `crates/mirro-core/src/models.rs` and `mirro serve` JSON responses. */
interface MirroEvent {
  id: string;
  source_type: string;
  source_channel?: string | null;
  sender?: string | null;
  content_text: string;
  media_refs: string[];
  tags: string[];
  occurred_at: string;
  occurred_at_ms: number;
  ingested_at: string;
  external_id?: string | null;
  content_hash: string;
  metadata?: string | null;
  noise_level?: number;
  noise_reason?: string | null;
  dedup_key?: string | null;
  canonical_channel?: string | null;
  account_uid?: string | null;
  origin_device_id?: string | null;
  ingested_seq?: number;
  quality_mask?: number;
  sender_id?: string | null;
  content_kind?: 'message' | 'document' | 'email' | 'issue' | 'event' | (string & {}) | null;
  sub_group?: string | null;
}
type IngestMode = 'append' | 'upsert';
interface IngestEventInput {
  id?: string;
  external_id?: string;
  source_type?: string;
  source_channel?: string;
  sender?: string;
  content_text: string;
  media_paths?: string[];
  tags?: string[];
  occurred_at?: string;
  metadata?: string;
  canonical_channel?: string;
  account_uid?: string;
  sender_id?: string;
  same_bucket_seq?: number;
  media_quality_hint?: number;
  content_kind?: 'message' | 'document' | 'email' | 'issue' | 'event' | (string & {});
  sub_group?: string;
}
interface IngestBatchResult {
  inserted_ids: string[];
  inserted: number;
  updated?: number;
  skipped: number;
  redacted: number;
  self_skipped: number;
}
interface MirroScopedChannel {
  source: string;
  channel: string;
}
interface EventSearchParams {
  keyword?: string;
  source?: string;
  sources?: string[];
  channel?: string;
  channels?: string[];
  scoped_channels?: MirroScopedChannel[];
  tag?: string;
  since?: string;
  until?: string;
  date?: string;
  limit?: number;
  max_chars?: number;
  include_noise?: boolean;
}
interface ChannelCount {
  channel?: string | null;
  count: number;
}
interface SourceGroup {
  source_type: string;
  total: number;
  channels: ChannelCount[];
}
interface ConversationSummary {
  source_type: string;
  channel: string;
  count: number;
  last_sender?: string | null;
  last_content: string;
  last_occurred_at: string;
  last_occurred_at_ms: number;
}
interface DecisionOption {
  label: string;
  action: string;
}
interface TodoUpdate {
  at: string;
  note: string;
  source_event_ids: string[];
}
interface MirroTodo {
  id: string;
  kind: string;
  horizon: string;
  title: string;
  detail?: string | null;
  proposed_md?: string | null;
  source_event_ids: string[];
  options: DecisionOption[];
  due_at?: string | null;
  notified: boolean;
  updates: TodoUpdate[];
  target_card_id?: string | null;
  evolve_mode?: string | null;
  suggested_rule?: string | null;
  tags: string[];
  status: string;
  created_by?: string | null;
  created_at: string;
}
interface TodoAddParams {
  kind: 'personal' | 'curation' | 'decision' | 'self_evolve' | (string & {});
  horizon?: 'today' | 'week' | 'long_term' | (string & {});
  title: string;
  detail?: string;
  proposed_md?: string;
  source_event_ids?: string[];
  options?: DecisionOption[];
  due_at?: string;
  target_card_id?: string;
  evolve_mode?: 'new' | 'update' | 'supersede' | (string & {});
  suggested_rule?: string;
  tags?: string[];
  created_by?: string;
}
interface TodoMergeParams {
  id: string;
  note: string;
  source_event_ids?: string[];
  due_at?: string;
}
interface TodoStatusResult {
  id: string;
  status: string;
  updated: boolean;
}
interface TodoApproveResult {
  file_path: string;
  card: MirroCard;
}
interface MirroSilentLog {
  id: string;
  channel: string;
  summary: string;
  reason: string;
  source_event_ids: string[];
  created_at: string;
}
interface MirroPreferenceRule {
  id: string;
  rule_text: string;
  source: string;
  enabled: boolean;
  created_at: string;
}
interface CardSourceRef {
  event_id: string;
  label: string;
}
interface CardFrontmatter {
  id: string;
  title: string;
  status: string;
  kind?: string | null;
  superseded_by?: string | null;
  version: number;
  last_referenced_at?: string | null;
  ref_count: number;
  tags: string[];
  sources: CardSourceRef[];
  created_by?: string | null;
  updated_at: string;
  rules: string[];
}
interface MirroCard {
  frontmatter: CardFrontmatter;
  body: string;
  file_path: string;
}
interface DailyWorkItem {
  project: string;
  topic: string;
  category?: string;
  time_span?: string;
  weight?: string;
  summary?: string[];
  refs?: string[];
  devices?: string[];
  tags?: string[];
}
interface DailySummaryVersion {
  date: string;
  version: number;
  title: string;
  summary_md: string;
  items: DailyWorkItem[];
  source_event_ids?: string[];
  event_count?: number;
  max_ingested_seq?: number;
  devices?: string[];
  prompt_version?: number | null;
  generated_by?: string | null;
  diff_note?: string | null;
  created_at?: string;
}
interface DailyDayOverview {
  date: string;
  status: string;
  total_events: number;
  generated_events: number;
  delta_events: number;
  devices: string[];
  new_devices?: string[];
  latest?: DailySummaryVersion | null;
  versions: DailySummaryVersion[];
}
interface DailySaveParams {
  date: string;
  title: string;
  summary_md: string;
  items?: DailyWorkItem[];
  source_event_ids?: string[];
  prompt_version?: number;
  generated_by?: string;
  diff_note?: string;
}
interface DailySaveResult {
  summary: DailySummaryVersion;
  md_path: string;
}
interface PingResult {
  version: string;
  root: string;
  data_version: number;
}
interface AutonomySettings {
  level: string;
  dedup_merge: boolean;
  quiet_start?: string;
  quiet_end?: string;
  lead_minutes?: number;
  [key: string]: unknown;
}
interface EvolutionSettings {
  default_mode: string;
  stale_days: number;
  [key: string]: unknown;
}
interface DailySummarySettings {
  sources?: string[];
  prompt_template?: string | null;
  [key: string]: unknown;
}
interface SettingsSnapshot {
  autonomy?: AutonomySettings;
  evolution?: EvolutionSettings;
  daily_summary?: DailySummarySettings;
  prompt_template?: string | null;
  coding_prompt_template?: string | null;
  reflect_prompt_template?: string | null;
  [key: string]: unknown;
}
interface MirroWorkspaceSummary {
  root: string;
  counts: {
    events: number;
    pending_todos: number;
    in_progress_todos: number;
    active_cards: number;
    silent_logs: number;
    prefs: number;
  };
  source_tree: SourceGroup[];
  autonomy: AutonomySettings;
  evolution: EvolutionSettings;
}
interface ConversationRef {
  kind: 'group' | 'direct' | 'project';
  key: string;
  title: string;
  enabled?: boolean;
}
interface ConversationCandidate {
  kind: 'group' | 'direct' | 'project';
  key: string;
  title: string;
  enabled?: boolean;
  subtitle?: string | null;
}
interface SourceConfigRecord {
  connector: string;
  conversations: ConversationRef[];
  enabled?: boolean | null;
  plugin_config?: Record<string, unknown> | null;
  agent_session?: unknown;
  wechat?: unknown;
}
interface SavedMediaResult {
  hash: string;
  local_path: string;
  mime_type: string;
  size_bytes: number;
  pointer: string;
}
interface PullProgress {
  conversation?: string | null;
  message: string;
  inserted: number;
  skipped: number;
}
interface ConnectorStatus {
  source: string;
  id: string;
  title: string;
  readiness: unknown;
  version?: string | null;
  conversations?: unknown[];
  setup?: unknown;
  wechat_info?: unknown;
  agent_session_info?: unknown;
  extra?: Record<string, unknown>;
}
interface PullParams {
  source?: string;
  days?: number;
  first_window_days?: number | null;
  since?: string;
  until?: string;
  all?: boolean;
  channels?: string[];
  conversations?: string[];
}
interface PullReport {
  conversations: number;
  inserted: number;
  updated?: number;
  skipped: number;
  media_saved: number;
  media_failed: number;
  redacted: number;
  self_skipped: number;
  files_scanned?: number;
  cancelled?: boolean;
  errors: string[];
}
interface MirroRunLogEntry {
  at: string;
  level: 'ok' | 'warn' | 'err' | 'run';
  text: string;
}
interface AgentRunInput {
  id?: string;
  kind: string;
  agent: string;
  targets?: string[];
  prompt_version?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cost_usd?: number;
  is_estimated?: boolean;
  duration_ms?: number;
  created_todos?: number;
  error?: string;
  created_at?: string;
  rendered_prompt?: string;
  status?: string;
  trigger?: string;
  summary?: string;
  steps?: MirroRunLogEntry[];
}
interface AgentRunRecordResult {
  recorded: boolean;
  id: string;
}
interface BotMessageRecord {
  id: string;
  seq: number;
  role: 'user' | 'assistant' | 'system_notice' | string;
  content: string;
  cards_json: string;
  steps_json: string;
  compacted: boolean;
  created_at: string;
}
interface BotWorkerRecord {
  id: string;
  title: string;
  role: string;
  goal: string;
  brief: string;
  tool_scope: string;
  fork_context: boolean;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'needs_attention' | string;
  summary?: string | null;
  result_md?: string | null;
  artifacts_json: string;
  steps_json: string;
  input_tokens: number;
  output_tokens: number;
  duration_ms: number;
  error?: string | null;
  parent_message_id?: string | null;
  created_at: string;
  updated_at: string;
}
interface BotWorkerMessageRecord {
  id: string;
  worker_id: string;
  seq: number;
  role: 'user' | 'assistant' | 'steer' | string;
  content: string;
  steps_json: string;
  artifacts_json: string;
  created_at: string;
}
interface MaintenanceSettings {
  enabled: boolean;
  interval_min: number;
  retention_days: number;
  filter_tool_logs: boolean;
  filter_build_output: boolean;
  filter_short_acks: boolean;
}
interface MaintenanceLog {
  id: string;
  ran_at: string;
  filtered: number;
  purged: number;
  freed_kb: number;
}
interface MaintenanceStats {
  total_noise: number;
  last_run?: MaintenanceLog | null;
  default_prompt: string;
}
interface MaintenanceStatusPayload {
  settings: MaintenanceSettings;
  stats: MaintenanceStats;
}
interface MirroAgentRunRecord {
  id: string;
  kind: string;
  agent: string;
  targets: string[];
  prompt_version?: number | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd?: number | null;
  is_estimated: boolean;
  duration_ms: number;
  created_todos: number;
  error?: string | null;
  created_at: string;
  rendered_prompt?: string | null;
  status?: string | null;
  trigger?: string | null;
  summary?: string | null;
  steps?: MirroRunLogEntry[];
}
/** Persistent bridge interface backed by `mirro serve` (or future native transports). */
interface MirroBridge {
  ping(): Promise<PingResult>;
  workspaceSummary(): Promise<MirroWorkspaceSummary>;
  searchEvents(params: EventSearchParams): Promise<MirroEvent[]>;
  getEventsByIds(ids: string[]): Promise<MirroEvent[]>;
  listConversations(source?: string): Promise<ConversationSummary[]>;
  ingestEvents(source: string, events: IngestEventInput[], mode?: IngestMode): Promise<IngestBatchResult>;
  reconcileChannel(source: string, params: {
    channel_renames?: Array<[string, string]>;
    sender_map?: Record<string, string>;
  }): Promise<{
    updated: number;
  }>;
  existingExternalIds(source: string, ids: string[]): Promise<string[]>;
  skippableExternalIds(source: string, ids: string[]): Promise<string[]>;
  attachMedia(source: string, externalId: string, mediaPaths: string[], qualityHint?: number): Promise<{
    attached: boolean;
  }>;
  cursorGet(source: string, key: string): Promise<string | null>;
  cursorSet(source: string, key: string, value: string): Promise<void>;
  cursorList(source: string): Promise<Record<string, string>>;
  cursorDelete(source: string, key: string): Promise<void>;
  sourceConfigGet(source: string): Promise<SourceConfigRecord>;
  sourceConfigSet(source: string, patch: {
    connector?: string;
    enabled?: boolean;
    plugin_config?: Record<string, unknown>;
    conversations?: ConversationRef[];
  }): Promise<SourceConfigRecord>;
  sourceMeGet(source: string): Promise<string | null>;
  sourceMeSet(source: string, name: string | null): Promise<void>;
  saveMedia(input: {
    local_path?: string;
    base64?: string;
    filename?: string;
    mime_type?: string;
  }): Promise<SavedMediaResult>;
  listTodos(params?: {
    status?: string;
    kind?: string;
  }): Promise<MirroTodo[]>;
  addTodo(params: TodoAddParams): Promise<MirroTodo>;
  mergeTodo(params: TodoMergeParams): Promise<MirroTodo>;
  updateTodoStatus(id: string, status: string): Promise<TodoStatusResult>;
  approveTodo(id: string, kind?: string): Promise<TodoApproveResult>;
  logSilent(params: {
    channel: string;
    summary: string;
    reason: string;
    source_event_ids?: string[];
  }): Promise<MirroSilentLog>;
  listSilentLogs(limit?: number): Promise<MirroSilentLog[]>;
  rescueSilentLog(id: string): Promise<MirroTodo>;
  listPrefs(all?: boolean): Promise<MirroPreferenceRule[]>;
  addPref(rule: string, source?: string): Promise<MirroPreferenceRule>;
  listCards(params?: {
    tag?: string;
    all?: boolean;
    touch_refs?: boolean;
  }): Promise<MirroCard[]>;
  staleCardIds(staleDays?: number): Promise<string[]>;
  getDaily(date?: string, version?: number): Promise<DailyDayOverview>;
  listDaily(params?: {
    days?: number;
    from?: string;
    to?: string;
    stale_only?: boolean;
  }): Promise<DailyDayOverview[]>;
  saveDaily(params: DailySaveParams): Promise<DailySaveResult>;
  sourcesStatus(forceWechat?: boolean): Promise<ConnectorStatus[]>;
  pullSources(params?: PullParams): Promise<PullReport>;
  getSettings(): Promise<SettingsSnapshot>;
  kvGet(key: string): Promise<string | null>;
  kvSet(key: string, value: string | null): Promise<void>;
  recordAgentRun(params: AgentRunInput): Promise<AgentRunRecordResult>;
  listAgentRuns(limit?: number, kind?: string): Promise<MirroAgentRunRecord[]>;
  countEventsBySource(source: string): Promise<number>;
  maintenanceStatus(): Promise<MaintenanceStatusPayload>;
  maintenanceSave(settings: MaintenanceSettings): Promise<{
    settings: MaintenanceSettings;
  }>;
  maintenanceRun(): Promise<MaintenanceLog>;
  botMessagesList(limit?: number, beforeSeq?: number): Promise<{
    items: BotMessageRecord[];
    has_more: boolean;
  }>;
  botMessageAppend(params: {
    id?: string;
    role: string;
    content: string;
    cards_json?: string;
    steps_json?: string;
  }): Promise<BotMessageRecord>;
  botMessageUpdate(params: {
    id: string;
    content?: string;
    cards_json?: string;
    steps_json?: string;
  }): Promise<BotMessageRecord | null>;
  botMessagesSearch(query: string, limit?: number): Promise<BotMessageRecord[]>;
  botMessagesMarkCompacted(upToSeq: number): Promise<{
    compacted: number;
  }>;
  botHistoryClear(): Promise<{
    ok: boolean;
  }>;
  botWorkersList(limit?: number): Promise<BotWorkerRecord[]>;
  botWorkerGet(id: string): Promise<BotWorkerRecord | null>;
  botWorkerUpsert(worker: BotWorkerRecord): Promise<BotWorkerRecord>;
  botWorkerMessagesList(workerId: string): Promise<BotWorkerMessageRecord[]>;
  botWorkerMessageAppend(params: {
    worker_id: string;
    role: string;
    content: string;
    steps_json?: string;
    artifacts_json?: string;
  }): Promise<BotWorkerMessageRecord>;
  dispose(): Promise<void>;
}
type MirroSourceCapability = 'pull' | 'watch' | 'webhook' | 'manual_import' | 'conversations' | 'detect_me' | 'media' | 'time_range' | 'reconcile_names';
type MirroSourceCategory = 'im' | 'agent' | 'mail' | 'feed' | 'docs' | 'dev' | 'custom';
interface SourceConfigField {
  key: string;
  label: string;
  type: 'string' | 'textarea' | 'secret' | 'boolean' | 'select' | 'number';
  description?: string;
  placeholder?: string;
  required?: boolean;
  default?: string | number | boolean;
  options?: Array<string | {
    value: string;
    label: string;
  }>;
}
interface SourceActionSpec {
  id: string;
  label: string;
  description?: string;
  variant?: 'default' | 'primary' | 'danger';
}
type MirroSourceUiSpec = {
  mode: 'custom';
  uiDir: string;
  entry?: string;
} | {
  mode: 'schema';
};
interface MirroSourceHooks {
  readonly signal: AbortSignal;
  onProgress(progress: PullProgress): void;
  emitEvent(type: string, payload: unknown): void;
}
interface MirroSourceContext {
  readonly sourceId: string;
  readonly root: string;
  readonly dataDir: string;
  readonly oauthCallbackUrl?: string;
  readonly bridge: MirroBridge;
  ingest(events: IngestEventInput[], opts?: {
    mode?: IngestMode;
  }): Promise<IngestBatchResult>;
  reconcileChannel(params: {
    channel_renames?: Array<[string, string]>;
    sender_map?: Record<string, string>;
  }): Promise<{
    updated: number;
  }>;
  saveMedia(input: {
    local_path?: string;
    base64?: string;
    filename?: string;
    mime_type?: string;
  }): Promise<SavedMediaResult>;
  readonly cursors: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    list(): Promise<Record<string, string>>;
    delete(key: string): Promise<void>;
  };
  readonly config: {
    get(): Promise<SourceConfigRecord>;
    set(patch: {
      connector?: string;
      enabled?: boolean;
      plugin_config?: Record<string, unknown>;
      conversations?: ConversationRef[];
    }): Promise<SourceConfigRecord>;
    pluginConfig<T = Record<string, unknown>>(): Promise<T>;
    savePluginConfig(patch: Record<string, unknown>): Promise<SourceConfigRecord>;
    conversations(): Promise<ConversationRef[]>;
    saveConversations(convs: ConversationRef[]): Promise<SourceConfigRecord>;
    me(): Promise<string | null>;
    setMe(name: string | null): Promise<void>;
  };
  readonly secrets: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    has(key: string): Promise<boolean>;
    unset(key: string): Promise<void>;
  };
  emitEvent(type: string, payload: unknown): void;
}
interface MirroSourceWebhookRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, string>;
  body: unknown;
  rawBody: string;
}
interface MirroSourcePlugin {
  readonly id: string;
  readonly pkg?: string;
  readonly version?: string;
  readonly title: string;
  readonly description?: string;
  readonly badge?: string;
  readonly accentColor?: string;
  readonly category?: MirroSourceCategory;
  readonly defaultTag?: string;
  readonly capabilities: readonly MirroSourceCapability[];
  readonly ui?: MirroSourceUiSpec;
  readonly configSchema?: readonly SourceConfigField[];
  readonly actions?: readonly SourceActionSpec[];
  status?(ctx: MirroSourceContext, opts?: {
    force?: boolean;
  }): Promise<ConnectorStatus>;
  pull?(ctx: MirroSourceContext, params?: PullParams, signalOrHooks?: AbortSignal | MirroSourceHooks): Promise<PullReport>;
  watch?(ctx: MirroSourceContext, signal: AbortSignal): Promise<void>;
  webhook?(ctx: MirroSourceContext, req: MirroSourceWebhookRequest): Promise<{
    status?: number;
    body?: unknown;
  }>;
  oauthCallback?(ctx: MirroSourceContext, query: Record<string, string>): Promise<{
    ok: boolean;
    message?: string;
  }>;
  searchConversations?(ctx: MirroSourceContext, query: string): Promise<ConversationCandidate[]>;
  describeConversations?(ctx: MirroSourceContext, items: ConversationCandidate[]): Promise<ConversationCandidate[]>;
  detectMe?(ctx: MirroSourceContext): Promise<string | null>;
  invokeAction?(ctx: MirroSourceContext, actionId: string, payload?: unknown): Promise<{
    message?: string;
    refreshStatus?: boolean;
    data?: unknown;
  }>;
  rpc?: Record<string, (ctx: MirroSourceContext, params: Record<string, unknown>, hooks: MirroSourceHooks) => Promise<unknown>>;
}
declare const SOURCE_TYPE = "dingtalk";
declare const CONNECTOR_ID = "dingtalk/dws";
declare const TITLE = "钉钉";
type DwsRunner = (args: string[], opts?: {
  cwd?: string;
  timeoutMs?: number;
}) => Promise<Record<string, unknown>>;
interface ToolSetup {
  summary: string;
  install_command: string;
  login_command: string;
  guide_url: string;
}
declare const TOOL_SETUP: ToolSetup;
declare class DwsError extends Error {
  readonly category: string;
  readonly reason: string;
  readonly isTimeout: boolean;
  constructor(message: string, category?: string, reason?: string, isTimeout?: boolean);
  get isAuth(): boolean;
  get isUnsupported(): boolean;
}
declare function runDws(args: string[], opts?: {
  cwd?: string;
  timeoutMs?: number;
}): Promise<Record<string, unknown>>;
declare function getDwsVersion(): Promise<string | null>;
declare function resetDwsCache(): void;
declare function parseDwsTimeMs(raw?: string | null): number | null;
declare function formatShanghaiIso(ms: number): string;
interface MediaRef {
  kind: 'media' | 'drive';
  id: string;
  name?: string;
}
interface ParsedDwsMessage {
  sender?: string;
  text: string;
  media: MediaRef[];
  occurredAt: string;
  occurredAtMs: number;
}
declare function parseDwsMessage(m: Record<string, unknown>): ParsedDwsMessage | null;
declare function checkReadiness(runner?: DwsRunner, force?: boolean): Promise<{
  readiness: unknown;
  version: string | null;
}>;
declare function getStatus(ctx: MirroSourceContext, force?: boolean): Promise<ConnectorStatus>;
declare function searchConversations(query: string, runner?: DwsRunner): Promise<ConversationCandidate[]>;
declare function describeConversations(candidates: ConversationCandidate[], runner?: DwsRunner): Promise<ConversationCandidate[]>;
declare function detectMe(runner?: DwsRunner): Promise<string | null>;
declare function pullDingTalk(ctx: MirroSourceContext, params?: PullParams, opts?: {
  runner?: DwsRunner;
  signal?: AbortSignal;
  onProgress?: (p: PullProgress) => void;
}): Promise<PullReport>;
declare const name = "mirro-source-dingtalk";
declare const inject: readonly ["mirro"];
declare function createDingTalkPlugin(uiDir?: string): MirroSourcePlugin;
declare function apply(ctx: Context): void;
export { CONNECTOR_ID, DwsError, DwsRunner, MediaRef, ParsedDwsMessage, SOURCE_TYPE, TITLE, TOOL_SETUP, ToolSetup, apply, checkReadiness, createDingTalkPlugin, describeConversations, detectMe, formatShanghaiIso, getDwsVersion, getStatus, inject, name, parseDwsMessage, parseDwsTimeMs, pullDingTalk, resetDwsCache, runDws, searchConversations };