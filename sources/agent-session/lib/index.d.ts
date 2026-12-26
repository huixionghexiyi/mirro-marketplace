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
type MirroRunTrigger = 'manual' | 'scheduled' | 'event';
interface MirroRunLogEntry {
  at: string;
  level: 'ok' | 'warn' | 'err' | 'run';
  text: string;
}
interface MirroDshPreflight {
  ready: boolean;
  code: 'ok' | 'missing_api_key' | 'missing_model' | 'missing_account' | 'dsh_unavailable';
  provider?: string;
  model?: string;
  requiredCredential?: string;
  message: string;
  timeoutSec: number;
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
type AgentDepth = 'dialogue_only' | 'with_tool_summary' | 'with_error_excerpt';
interface AgentProviderDetection {
  detected: boolean;
  session_files: number;
  paths: string[];
}
interface DeclarativeAgentProviderSpec {
  id: string;
  title: string;
  description?: string;
  badge?: string;
  accentColor?: string;
  format: 'jsonl' | 'json';
  root_dir: string;
  file_pattern?: string;
  messages_path?: string;
  role_path: string;
  content_path: string;
  time_path?: string;
  project_path?: string;
  session_id_path?: string;
  user_roles?: string[];
  assistant_roles?: string[];
}
interface AgentSessionPluginConfig {
  depth: AgentDepth;
  redact_secrets: boolean;
  include_subagents: boolean;
  exclude_paths: string[];
  providers: Record<string, boolean>;
  custom_paths?: Record<string, string[]>;
  provider_configs?: Record<string, Record<string, unknown>>;
  declarative_providers?: DeclarativeAgentProviderSpec[];
}
interface BotRuleDraftArtifact {
  type: 'rule_draft';
  id: string;
  name: string;
  icon: string;
  category: string;
  description: string;
  scheduleMode: string;
  scheduleTime?: string;
  tools: string[];
  variables: string[];
  markdown: string;
  valid: boolean;
  errors?: string[];
  estimatedTokens?: number;
  installed?: boolean;
}
interface BotWorkerRefArtifact {
  type: 'worker_ref';
  workerId: string;
  title: string;
  role: string;
  goal: string;
}
interface BotCitationArtifact {
  type: 'citations';
  items: Array<{
    eventId: string;
    label: string;
  }>;
}
type BotArtifact = BotRuleDraftArtifact | BotWorkerRefArtifact | BotCitationArtifact;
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
interface BotCompactionState {
  summary: string;
  compactedUpToSeq: number;
  compactedCount: number;
  updatedAt: string;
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
type MirroTaskEffort = 'low' | 'medium' | 'high';
type MirroTaskScheduleMode = 'manual' | 'timed' | 'event';
interface MirroTaskPresetConfig {
  inheritModel: boolean;
  provider?: string;
  model?: string;
  effort: MirroTaskEffort;
  persona: string;
  tools: string[];
  compactionThresholdChars?: number;
  presetId?: string;
  userPresetId?: string;
}
interface MirroTaskScheduleConfig {
  auto: boolean;
  mode: MirroTaskScheduleMode;
  pausedUntil?: string | null;
  time: string;
  weekdays: number[];
  pullBeforeRun: boolean;
  catchUpNextDay: boolean;
  threshold: number;
  dailyCap: number;
  activeStart: string;
  activeEnd: string;
  sources?: string[];
  resyncPolicy?: 'mark_stale' | 'auto_recalc';
  notifyMode?: 'island_only' | 'desktop';
  /** Device ID owning automatic scheduled runs (empty/"any" = any device, or specific device_id). */
  runDeviceId?: string | null;
}
interface MirroTaskPromptLayers {
  sys: string;
  pref: string;
  rules: string;
  proto: string;
}
interface MirroTaskPromptVersion {
  version: number;
  savedAt: string;
  reason: string;
  scope: string;
  layers: MirroTaskPromptLayers;
}
interface MirroTaskUserConfig {
  name?: string;
  enabled?: boolean;
  uninstalled?: boolean;
  preset?: Partial<MirroTaskPresetConfig>;
  schedule?: Partial<MirroTaskScheduleConfig>;
  promptOverlays?: Record<string, Partial<MirroTaskPromptLayers>>;
  promptHistory?: MirroTaskPromptVersion[];
}
interface MirroTaskCatalogEntry {
  id: string;
  pkg: string;
  version: string;
  name: string;
  icon: string;
  description: string;
  category: string;
  author: string;
  origin: 'official' | 'community' | 'local';
  core: boolean;
  enabled: boolean;
  dest: 'triage' | 'daily' | 'vault';
  preset: MirroTaskPresetConfig;
  defaultPreset: MirroTaskPresetConfig;
  schedule: MirroTaskScheduleConfig;
  defaultSchedule: MirroTaskScheduleConfig;
  prompt: MirroTaskPromptLayers;
  defaultPrompt: MirroTaskPromptLayers;
  scopePrompts: Record<string, Partial<MirroTaskPromptLayers>>;
  promptHistory: MirroTaskPromptVersion[];
  nextTriggerHint: string;
  rawMarkdown?: string;
}
interface MirroTaskMarketEntry {
  id: string;
  pkg: string;
  version: string;
  name: string;
  icon: string;
  description: string;
  category: string;
  author: string;
  origin: 'official' | 'community' | 'local';
  core: boolean;
  installed: boolean;
  enabled: boolean;
  defaultPreset: MirroTaskPresetConfig;
  defaultSchedule: MirroTaskScheduleConfig;
  rawMarkdown?: string;
}
interface MirroTaskCompiledPreview {
  taskId: string;
  scope: string;
  sys: string;
  pref: string;
  rules: string;
  proto: string;
  fullText: string;
  missingPlaceholders: string[];
  estimatedTokens: number;
}
interface MirroTaskMdParseResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  meta: Record<string, unknown>;
  sections: Partial<MirroTaskPromptLayers>;
  estimatedTokens: number;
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
type MirroVariableColor = 'blue' | 'purple' | 'green' | 'orange' | 'teal' | 'pink';
type MirroSourceScopeWindow = 'incremental' | 'today' | '3d' | '7d';
interface MirroSourceScopeConfig {
  sources: string[];
  channels: string[];
  scopedChannels?: MirroScopedChannel[];
  window: MirroSourceScopeWindow;
  keywords?: string;
}
interface MirroCustomVariableItem {
  id: string;
  text: string;
  enabled: boolean;
  source?: string;
}
interface MirroCustomVariable {
  id: string;
  label: string;
  color: MirroVariableColor;
  desc: string;
  kind: 'text' | 'list' | 'source_scope';
  enabled: boolean;
  value: string;
  items: MirroCustomVariableItem[];
  scope?: MirroSourceScopeConfig;
  updatedAt?: string;
}
/** Idempotent cleanup callback returned by registry `register()` methods. */
type Disposer = () => void;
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
interface SourceSubPluginSummary {
  id: string;
  pkg?: string;
  version?: string;
  title: string;
  badge: string;
  accentColor?: string;
  enabled: boolean;
  origin?: 'official' | 'community' | 'local' | 'declarative';
  uiMode?: 'custom' | 'schema' | 'declarative';
}
interface SourceCatalogEntry {
  id: string;
  pkg?: string;
  version?: string;
  title: string;
  description?: string;
  badge: string;
  accentColor?: string;
  category: MirroSourceCategory;
  defaultTag?: string;
  capabilities: readonly MirroSourceCapability[];
  ui: {
    mode: 'custom';
    url: string;
  } | {
    mode: 'schema';
  };
  configSchema: readonly SourceConfigField[];
  actions: readonly SourceActionSpec[];
  enabled: boolean;
  configured: boolean;
  conversationsCount: number;
  subPlugins?: SourceSubPluginSummary[];
}
interface MarketPluginEntry {
  id: string;
  pkg: string;
  version: string;
  title: string;
  description: string;
  badge: string;
  accentColor?: string;
  category: MirroSourceCategory;
  origin: 'official' | 'community' | 'local';
  uiMode: 'custom' | 'schema';
  installSpec: string;
  installed: boolean;
  enabled: boolean;
  driver?: string;
  pluginKind?: 'source' | 'source-subplugin' | 'task';
  hostSource?: string;
  providerId?: string;
  probePaths?: string[];
  localDetected?: boolean;
}
interface MirroSourceRegistry {
  register(plugin: MirroSourcePlugin): Disposer;
  list(): MirroSourcePlugin[];
  get(id: string): MirroSourcePlugin | undefined;
}
interface NormalizedAgentTurn {
  external_id: string;
  session_id: string;
  project?: string;
  title?: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content_text: string;
  occurred_at: string;
  metadata?: Record<string, unknown>;
}
interface AgentProviderPullContext {
  readonly mirroRoot: string;
  readonly dshHome: string;
  readonly config: AgentSessionPluginConfig;
  readonly customPaths: string[];
  readonly providerConfig: Record<string, unknown>;
  readonly cutoffMs: number | null;
  readonly signal: AbortSignal;
  readonly report: PullReport;
  readonly sourceCtx: MirroSourceContext;
  categoryTagFor(channel: string): string;
  onProgress(progress: PullProgress): void;
}
interface AgentSessionProvider {
  readonly id: string;
  readonly pkg?: string;
  readonly version?: string;
  readonly title: string;
  readonly description?: string;
  readonly badge?: string;
  readonly accentColor?: string;
  readonly builtin?: boolean;
  readonly origin?: 'official' | 'community' | 'local' | 'declarative';
  readonly defaultEnabled?: boolean;
  readonly ui?: MirroSourceUiSpec;
  readonly configSchema?: readonly SourceConfigField[];
  readonly actions?: readonly SourceActionSpec[];
  readonly declarativeSpec?: DeclarativeAgentProviderSpec;
  defaultDirs?(): string[];
  detect?(opts: {
    includeSubagents: boolean;
    customPaths?: string[];
    providerConfig?: Record<string, unknown>;
  }): Promise<AgentProviderDetection>;
  pull?(ctx: AgentProviderPullContext): Promise<void>;
  invokeAction?(ctx: MirroSourceContext, actionId: string, payload?: unknown, providerConfig?: Record<string, unknown>): Promise<{
    message?: string;
    refreshStatus?: boolean;
    data?: unknown;
  }>;
  rpc?: Record<string, (ctx: MirroSourceContext, params: Record<string, unknown>, providerConfig: Record<string, unknown>) => Promise<unknown>>;
  discover?(): Promise<string[]>;
  readIncremental?(cursor: string | undefined, signal?: AbortSignal): Promise<{
    turns: NormalizedAgentTurn[];
    nextCursor?: string;
  }>;
}
interface AgentSessionRegistry {
  register(provider: AgentSessionProvider): Disposer;
  list(): AgentSessionProvider[];
  get(id: string): AgentSessionProvider | undefined;
}
interface MirroPromptLayerSpec {
  sys?: string;
  pref?: string;
  rules: string;
  proto?: string;
}
interface MirroPromptTask {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly kind: MirroTaskKind;
  readonly preset?: string;
  readonly layers: MirroPromptLayerSpec;
  readonly pkg?: string;
  readonly version?: string;
  readonly icon?: string;
  readonly category?: string;
  readonly author?: string;
  readonly origin?: 'official' | 'community' | 'local';
  readonly core?: boolean;
  readonly dest?: 'triage' | 'daily' | 'vault';
  readonly defaultPreset?: MirroTaskPresetConfig;
  readonly defaultSchedule?: MirroTaskScheduleConfig;
  readonly defaultPrompt?: MirroTaskPromptLayers;
  readonly defaultScopePrompts?: Record<string, Partial<MirroTaskPromptLayers>>;
  readonly rawMarkdown?: string;
  buildUserPrompt?(bridge: MirroBridge, request: MirroRunRequest): Promise<string>;
}
interface MirroPromptRegistry {
  register(task: MirroPromptTask): Disposer;
  list(): MirroPromptTask[];
  get(id: string): MirroPromptTask | undefined;
}
type MirroTaskKind = 'triage' | 'daily' | 'reflect' | (string & {});
interface MirroRunRequest {
  task: MirroTaskKind;
  source?: string;
  channel?: string;
  since?: string;
  date?: string;
  prompt?: string;
  wait?: boolean;
  trigger?: MirroRunTrigger;
  timeoutSec?: number;
}
type MirroRunStatus = 'running' | 'completed' | 'failed' | 'blocked_no_key' | 'timeout' | 'cancelled';
interface MirroRunResult {
  sessionId: string;
  task: MirroTaskKind;
  preset: string;
  status: MirroRunStatus;
  trigger?: MirroRunTrigger;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  summary?: string;
  finalText?: string;
  renderedPrompt?: string;
  steps?: MirroRunLogEntry[];
  diagnosticCode?: string;
  requiredCredential?: string;
  usage?: {
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    is_estimated: boolean;
  };
  error?: string;
}
interface MirroRunStep {
  text: string;
  done: boolean;
}
type MirroRunStreamEvent = {
  type: 'step';
  sessionId: string;
  step: MirroRunStep;
  steps: MirroRunStep[];
} | {
  type: 'step_done';
  sessionId: string;
  steps: MirroRunStep[];
} | {
  type: 'message';
  sessionId: string;
  text: string;
} | {
  type: 'done';
  sessionId: string;
  result: MirroRunResult;
};
interface MirroTaskRunner {
  run(request: MirroRunRequest, signal?: AbortSignal): Promise<MirroRunResult>;
  listRuns(): MirroRunResult[];
  cancel?(sessionId: string): boolean;
  subscribe?(sessionId: string, listener: (ev: MirroRunStreamEvent) => void): Disposer;
}
/** Main Cordis service published at `ctx.mirro`. */
interface MirroService {
  readonly root: string;
  readonly bridge: MirroBridge;
  readonly sources: MirroSourceRegistry;
  readonly agentSessions: AgentSessionRegistry;
  readonly prompts: MirroPromptRegistry;
  readonly runner: MirroTaskRunner;
}
declare class NamedRegistry<T extends {
  readonly id: string;
}> {
  private readonly label;
  private readonly items;
  constructor(label: string);
  register(item: T): Disposer;
  list(): T[];
  get(id: string): T | undefined;
}
declare function createSourceRegistry(): MirroSourceRegistry;
declare function createAgentSessionRegistry(): AgentSessionRegistry;
declare function createPromptRegistry(): MirroPromptRegistry;
declare const SOURCE_TYPE = "agent_session";
declare const MAX_EVENT_CHARS = 4000;
declare const MAX_TOOL_SUMMARY_CHARS = 300;
interface FileCursor {
  path: string;
  byte_offset: number;
  size: number;
  mtime_ms: number;
  session_id: string;
  pending_tools: string[];
  pending_anchor: string | null;
  pending_ts: string | null;
  cwd: string | null;
  ai_title: string | null;
  has_user_input: boolean;
  last_sync_at: string | null;
}
declare function emptyCursor(path?: string, sessionId?: string): FileCursor;
declare function parseCursor(raw: string | null | undefined): FileCursor | null;
declare function nowShanghaiRfc3339(date?: Date): string;
declare function normalizeTimestamp(raw?: string | number | null): string;
declare function canonicalizePath(path: string): string;
/** Matches legacy Rust cursor keys (`<provider>:<sha256(canonPath)[..16]>`). */
declare function cursorKey(provider: string, filePath: string): string;
declare function expandTilde(raw: string): string;
declare function isUnderPath(candidate: string, root: string): boolean;
declare function isExcludedPath(candidate: string, mirroRoot: string, excludePaths: readonly string[], dshHome?: string): boolean;
declare function isMirroPrompt(text: string): boolean;
declare function pathBasename(raw: string): string;
declare function projectChannel(provider: string, projectPath?: string | null): string;
declare function truncateText(text: string, maxChars: number): string;
declare function truncateInline(text: string, maxChars: number): string;
declare function formatToolSummary(items: string[]): string;
interface IncrementalReadResult {
  unchanged: boolean;
  lines: string[];
  newOffset: number;
  size: number;
  mtimeMs: number;
  reset: boolean;
}
declare function readIncrementalLines(filePath: string, prev: FileCursor | null): IncrementalReadResult;
declare function loadCursorIfFresh(sourceCtx: MirroSourceContext, ckey: string, filePath: string, cutoffMs: number | null): Promise<{
  skip: true;
} | {
  skip: false;
  prev: FileCursor | null;
}>;
declare function saveCursor(sourceCtx: MirroSourceContext, ckey: string, cur: FileCursor): Promise<void>;
/** Idempotent 7-class secret redactor matching former Rust `redact_secrets`. */
declare function redactSecrets(input: string): {
  text: string;
  count: number;
};
declare function redactAndCount(text: string, enabled: boolean, report: PullReport): string;
declare function buildMeta(provider: string, sessionId: string, turnKind: string, cwd?: string | null, title?: string | null, model?: string | null): string;
declare function makeEvent(provider: string, sessionId: string, extSuffix: string, channel: string, sender: string, content: string, tags: string[], ts: string, turnKind: string, cur: FileCursor, model?: string | null): IngestEventInput;
declare function flushTools(provider: string, cur: FileCursor, channel: string, tags: string[], out: IngestEventInput[]): void;
declare function ingestCandidates(sourceCtx: MirroSourceContext, candidates: IngestEventInput[], report: PullReport): Promise<void>;
declare function sanitizeExternalEvent(input: IngestEventInput, mirroRoot: string, cfg: AgentSessionPluginConfig, dshHome?: string): {
  event: IngestEventInput;
  redacted: number;
} | null;
declare function fileStem(filePath: string): string;
/** Zero-code local presence probe for sub-plugin `mirro.probePaths` declarations. */
declare function probePathsExist(paths?: readonly string[]): boolean;
/** Safe dot/index path getter supporting `$.a.b[0].c` syntax. */
declare function getByDotPath(obj: unknown, rawPath?: string): unknown;
declare function extractTextValue(val: unknown): string;
declare function collectDeclarativeFiles(spec: DeclarativeAgentProviderSpec, overrideDirs?: string[]): string[];
interface DeclarativePreviewItem {
  ok: boolean;
  role: string;
  project: string;
  session_id: string;
  occurred_at: string;
  content_text: string;
  redacted: number;
}
declare function previewDeclarativeSpec(spec: DeclarativeAgentProviderSpec, sampleText?: string, redact?: boolean): {
  items: DeclarativePreviewItem[];
  source: 'sample' | 'file' | 'none';
  filePath?: string;
  totalRedacted: number;
};
declare function normalizeDeclarativeSpec(raw: unknown): DeclarativeAgentProviderSpec;
declare function createDeclarativeProvider(spec: DeclarativeAgentProviderSpec): AgentSessionProvider;
declare const name = "mirro-source-agent-session";
declare const inject: readonly ["mirro"];
declare function resolveConfig(rec: SourceConfigRecord, registry: AgentSessionRegistry): AgentSessionPluginConfig;
interface AgentSessionPluginHandle {
  plugin: MirroSourcePlugin;
  dispose(): void;
}
declare function createAgentSessionHub(registry: AgentSessionRegistry, uiDir?: string): AgentSessionPluginHandle;
declare function createAgentSessionPlugin(registry: AgentSessionRegistry, uiDir?: string): MirroSourcePlugin;
declare function apply(ctx: Context): void;
export { AgentDepth, AgentProviderDetection, AgentProviderPullContext, AgentRunInput, AgentRunRecordResult, AgentSessionPluginConfig, AgentSessionPluginHandle, AgentSessionProvider, AgentSessionRegistry, AutonomySettings, BotArtifact, BotCitationArtifact, BotCompactionState, BotMessageRecord, BotRuleDraftArtifact, BotWorkerMessageRecord, BotWorkerRecord, BotWorkerRefArtifact, CardFrontmatter, CardSourceRef, ChannelCount, ConnectorStatus, ConversationCandidate, ConversationRef, ConversationSummary, DailyDayOverview, DailySaveParams, DailySaveResult, DailySummarySettings, DailySummaryVersion, DailyWorkItem, DecisionOption, DeclarativeAgentProviderSpec, DeclarativePreviewItem, Disposer, EventSearchParams, EvolutionSettings, FileCursor, IncrementalReadResult, IngestBatchResult, IngestEventInput, IngestMode, MAX_EVENT_CHARS, MAX_TOOL_SUMMARY_CHARS, MaintenanceLog, MaintenanceSettings, MaintenanceStats, MaintenanceStatusPayload, MarketPluginEntry, MirroAgentRunRecord, MirroBridge, MirroCard, MirroCustomVariable, MirroCustomVariableItem, MirroDshPreflight, MirroEvent, MirroPreferenceRule, MirroPromptLayerSpec, MirroPromptRegistry, MirroPromptTask, MirroRunLogEntry, MirroRunRequest, MirroRunResult, MirroRunStatus, MirroRunStep, MirroRunStreamEvent, MirroRunTrigger, MirroScopedChannel, MirroService, MirroSilentLog, MirroSourceCapability, MirroSourceCategory, MirroSourceContext, MirroSourceHooks, MirroSourcePlugin, MirroSourceRegistry, MirroSourceScopeConfig, MirroSourceScopeWindow, MirroSourceUiSpec, MirroSourceWebhookRequest, MirroTaskCatalogEntry, MirroTaskCompiledPreview, MirroTaskEffort, MirroTaskKind, MirroTaskMarketEntry, MirroTaskMdParseResult, MirroTaskPresetConfig, MirroTaskPromptLayers, MirroTaskPromptVersion, MirroTaskRunner, MirroTaskScheduleConfig, MirroTaskScheduleMode, MirroTaskUserConfig, MirroTodo, MirroVariableColor, MirroWorkspaceSummary, NamedRegistry, NormalizedAgentTurn, PingResult, PullParams, PullProgress, PullReport, SOURCE_TYPE, SavedMediaResult, SettingsSnapshot, SourceActionSpec, SourceCatalogEntry, SourceConfigField, SourceConfigRecord, SourceGroup, SourceSubPluginSummary, TodoAddParams, TodoApproveResult, TodoMergeParams, TodoStatusResult, TodoUpdate, apply, buildMeta, canonicalizePath, collectDeclarativeFiles, createAgentSessionHub, createAgentSessionPlugin, createAgentSessionRegistry, createDeclarativeProvider, createPromptRegistry, createSourceRegistry, cursorKey, emptyCursor, expandTilde, extractTextValue, fileStem, flushTools, formatToolSummary, getByDotPath, ingestCandidates, inject, isExcludedPath, isMirroPrompt, isUnderPath, loadCursorIfFresh, makeEvent, name, normalizeDeclarativeSpec, normalizeTimestamp, nowShanghaiRfc3339, parseCursor, pathBasename, previewDeclarativeSpec, probePathsExist, projectChannel, readIncrementalLines, redactAndCount, redactSecrets, resolveConfig, sanitizeExternalEvent, saveCursor, truncateInline, truncateText };