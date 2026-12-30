export const PUBLIC_CATEGORIES = [
  "Fitness Session",
  "Pilates Session",
  "Yoga Session",
  "Functional Training",
  "Mindfulness Session",
  "Scheduled Session",
] as const;

export type PublicCategory = (typeof PUBLIC_CATEGORIES)[number];

export const RUNTIME_STATES = [
  "CAPTURING",
  "IDLE_SCHEDULE",
  "PAUSED_LOCAL",
  "RECOVERING_USB",
] as const;

export type RuntimeState = (typeof RUNTIME_STATES)[number];

export const OPERATOR_MODES = ["AUTO", "MANUAL_ON", "MANUAL_OFF"] as const;

export type OperatorMode = (typeof OPERATOR_MODES)[number];

export type CourseStatus = "ok" | "moderate" | "elevated";

export type NonEmptyArray<T> = readonly [T, ...T[]];

export type ParseResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "error"; readonly message: string };

export interface MonitorState {
  readonly active: boolean;
  readonly runtime_state: RuntimeState;
  readonly mode: OperatorMode;
  readonly updated_ts: number;
  readonly next_window_start_ts: number | null;
  readonly current_window_end_ts: number | null;
  readonly hardware_floor_dba: number;
  readonly calibrated: boolean;
}

export const DEFAULT_MONITOR_STATE: MonitorState = {
  active: false,
  runtime_state: "IDLE_SCHEDULE",
  mode: "AUTO",
  updated_ts: 0,
  next_window_start_ts: null,
  current_window_end_ts: null,
  hardware_floor_dba: 29.5,
  calibrated: false,
};

export interface Sample2s {
  readonly ts: number;
  readonly laeq: number;
  readonly lafmax: number;
  readonly leq_speech: number;
}

export interface Rollup1m {
  readonly minute_ts: number;
  readonly laeq: number;
  readonly lafmax: number;
  readonly leq_speech: number;
  readonly sample_count: number;
}

export interface PublicCourseSlot {
  readonly slot_id: string;
  readonly start_ts: number;
  readonly end_ts: number;
  readonly category: PublicCategory;
}

export interface IngestBatch {
  readonly state: MonitorState | undefined;
  readonly samples_2s: readonly Sample2s[];
  readonly rollups_1m: readonly Rollup1m[];
  readonly course_slots: readonly PublicCourseSlot[];
}

export interface QuietBaseline {
  readonly laeq_l90: number;
  readonly speech_l90: number;
  readonly pause_minutes_used: number;
}

export const DEFAULT_QUIET_BASELINE: QuietBaseline = {
  laeq_l90: 31.8,
  speech_l90: 25.0,
  pause_minutes_used: 0,
};

export interface CourseScorecardEntry {
  readonly slot_id: string;
  readonly start_ts: number;
  readonly end_ts: number;
  readonly category: PublicCategory;
  readonly minute_count: number;
  readonly laeq: number;
  readonly lafmax: number;
  readonly leq_speech: number;
  readonly pause_laeq: number;
  readonly pause_speech: number;
  readonly broadband_delta_db: number;
  readonly speech_delta_db: number;
  readonly ta_limit_dba: 25 | 35;
  readonly status: CourseStatus;
}

export interface HealthPayload {
  readonly ok: true;
  readonly server_ts: number;
}

export interface IngestSuccessPayload {
  readonly ok: true;
  readonly ingested_2s: number;
  readonly ingested_1m: number;
  readonly ingested_slots: number;
}

export interface ErrorPayload {
  readonly ok: false;
  readonly error: string;
}

export interface LivePayload {
  readonly server_ts: number;
  readonly state: MonitorState;
  readonly baseline: QuietBaseline;
  readonly samples_2s: readonly Sample2s[];
  readonly rollups_today_1m: readonly Rollup1m[];
  readonly course_slots: readonly PublicCourseSlot[];
}

export interface HistoryPayload {
  readonly server_ts: number;
  readonly days: number;
  readonly state: MonitorState;
  readonly baseline: QuietBaseline;
  readonly rollups_1m: readonly Rollup1m[];
  readonly course_slots: readonly PublicCourseSlot[];
  readonly course_scorecard: readonly CourseScorecardEntry[];
}

export type SqlBindValue = string | number | null;

export interface D1QueryResult {
  readonly results: readonly Record<string, unknown>[];
}

export interface D1Statement {
  bind(...values: SqlBindValue[]): D1Statement;
  all(): Promise<D1QueryResult>;
  first(): Promise<Record<string, unknown> | null>;
  run(): Promise<unknown>;
}

export interface D1DatabaseBinding {
  prepare(query: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
  exec(query: string): Promise<unknown>;
}

export interface Env {
  readonly DB: D1DatabaseBinding;
  readonly INGEST_TOKEN?: string;
}
