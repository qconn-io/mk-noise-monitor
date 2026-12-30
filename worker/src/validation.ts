import {
  DEFAULT_MONITOR_STATE,
  type IngestBatch,
  type MonitorState,
  type OperatorMode,
  type ParseResult,
  type PublicCategory,
  type PublicCourseSlot,
  type Rollup1m,
  type RuntimeState,
  type Sample2s,
} from "./types.js";

const MAX_SAMPLES_2S = 500;
const MAX_ROLLUPS_1M = 500;
const MAX_COURSE_SLOTS = 200;
const MAX_SLOT_ID_LENGTH = 64;
const SECONDS_PER_DAY = 86400;
const DEFAULT_LIVE_WINDOW_SEC = 10800;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

export function isPublicCategory(value: unknown): value is PublicCategory {
  switch (value) {
    case "Fitness Session":
    case "Pilates Session":
    case "Yoga Session":
    case "Functional Training":
    case "Mindfulness Session":
    case "Scheduled Session":
      return true;
    default:
      return false;
  }
}

export function isRuntimeState(value: unknown): value is RuntimeState {
  switch (value) {
    case "CAPTURING":
    case "IDLE_SCHEDULE":
    case "PAUSED_LOCAL":
    case "RECOVERING_USB":
      return true;
    default:
      return false;
  }
}

export function isOperatorMode(value: unknown): value is OperatorMode {
  switch (value) {
    case "AUTO":
    case "MANUAL_ON":
    case "MANUAL_OFF":
      return true;
    default:
      return false;
  }
}

function parseNullableTimestamp(
  value: unknown,
  field: string,
): ParseResult<number | null> {
  if (value === null) {
    return { kind: "ok", value: null };
  }
  if (!isFiniteNumber(value)) {
    return { kind: "error", message: `${field} must be a finite number or null` };
  }
  return { kind: "ok", value: Math.trunc(value) };
}

export function parseMonitorState(raw: unknown): ParseResult<MonitorState> {
  if (!isRecord(raw)) {
    return { kind: "error", message: "state must be an object" };
  }
  const active = raw["active"];
  if (typeof active !== "boolean") {
    return { kind: "error", message: "state.active must be a boolean" };
  }
  const runtimeState = raw["runtime_state"];
  if (!isRuntimeState(runtimeState)) {
    return { kind: "error", message: "state.runtime_state is invalid" };
  }
  const mode = raw["mode"];
  if (!isOperatorMode(mode)) {
    return { kind: "error", message: "state.mode is invalid" };
  }
  const updatedTs = raw["updated_ts"];
  if (!isFiniteNumber(updatedTs)) {
    return { kind: "error", message: "state.updated_ts must be a finite number" };
  }
  const nextWindow = parseNullableTimestamp(
    raw["next_window_start_ts"],
    "state.next_window_start_ts",
  );
  if (nextWindow.kind === "error") {
    return nextWindow;
  }
  const currentWindow = parseNullableTimestamp(
    raw["current_window_end_ts"],
    "state.current_window_end_ts",
  );
  if (currentWindow.kind === "error") {
    return currentWindow;
  }
  const hardwareFloor = raw["hardware_floor_dba"];
  if (!isFiniteNumber(hardwareFloor)) {
    return {
      kind: "error",
      message: "state.hardware_floor_dba must be a finite number",
    };
  }
  const calibrated = raw["calibrated"];
  if (typeof calibrated !== "boolean") {
    return { kind: "error", message: "state.calibrated must be a boolean" };
  }
  return {
    kind: "ok",
    value: {
      active,
      runtime_state: runtimeState,
      mode,
      updated_ts: Math.trunc(updatedTs),
      next_window_start_ts: nextWindow.value,
      current_window_end_ts: currentWindow.value,
      hardware_floor_dba: hardwareFloor,
      calibrated,
    },
  };
}

function parseSample2s(raw: unknown, index: number): ParseResult<Sample2s> {
  if (!isRecord(raw)) {
    return { kind: "error", message: `samples_2s[${index}] must be an object` };
  }
  const ts = raw["ts"];
  const laeq = raw["laeq"];
  const lafmax = raw["lafmax"];
  const leqSpeech = raw["leq_speech"];
  if (!isSafeInteger(ts)) {
    return { kind: "error", message: `samples_2s[${index}].ts must be an integer` };
  }
  if (!isFiniteNumber(laeq)) {
    return {
      kind: "error",
      message: `samples_2s[${index}].laeq must be a finite number`,
    };
  }
  if (!isFiniteNumber(lafmax)) {
    return {
      kind: "error",
      message: `samples_2s[${index}].lafmax must be a finite number`,
    };
  }
  if (!isFiniteNumber(leqSpeech)) {
    return {
      kind: "error",
      message: `samples_2s[${index}].leq_speech must be a finite number`,
    };
  }
  return {
    kind: "ok",
    value: { ts, laeq, lafmax, leq_speech: leqSpeech },
  };
}

function parseRollup1m(raw: unknown, index: number): ParseResult<Rollup1m> {
  if (!isRecord(raw)) {
    return { kind: "error", message: `rollups_1m[${index}] must be an object` };
  }
  const minuteTs = raw["minute_ts"];
  const laeq = raw["laeq"];
  const lafmax = raw["lafmax"];
  const leqSpeech = raw["leq_speech"];
  const sampleCount = raw["sample_count"];
  if (!isSafeInteger(minuteTs)) {
    return {
      kind: "error",
      message: `rollups_1m[${index}].minute_ts must be an integer`,
    };
  }
  if (!isFiniteNumber(laeq)) {
    return {
      kind: "error",
      message: `rollups_1m[${index}].laeq must be a finite number`,
    };
  }
  if (!isFiniteNumber(lafmax)) {
    return {
      kind: "error",
      message: `rollups_1m[${index}].lafmax must be a finite number`,
    };
  }
  if (!isFiniteNumber(leqSpeech)) {
    return {
      kind: "error",
      message: `rollups_1m[${index}].leq_speech must be a finite number`,
    };
  }
  if (!isSafeInteger(sampleCount) || sampleCount < 0) {
    return {
      kind: "error",
      message: `rollups_1m[${index}].sample_count must be a non-negative integer`,
    };
  }
  return {
    kind: "ok",
    value: {
      minute_ts: minuteTs,
      laeq,
      lafmax,
      leq_speech: leqSpeech,
      sample_count: sampleCount,
    },
  };
}

function parseCourseSlot(
  raw: unknown,
  index: number,
): ParseResult<PublicCourseSlot> {
  if (!isRecord(raw)) {
    return { kind: "error", message: `course_slots[${index}] must be an object` };
  }
  const slotId = raw["slot_id"];
  if (
    typeof slotId !== "string" ||
    slotId.trim().length === 0 ||
    slotId.length > MAX_SLOT_ID_LENGTH
  ) {
    return {
      kind: "error",
      message: `course_slots[${index}].slot_id must be a non-empty string up to ${MAX_SLOT_ID_LENGTH} chars`,
    };
  }
  const startTs = raw["start_ts"];
  if (!isSafeInteger(startTs)) {
    return {
      kind: "error",
      message: `course_slots[${index}].start_ts must be an integer`,
    };
  }
  const endTs = raw["end_ts"];
  if (!isSafeInteger(endTs) || endTs <= startTs) {
    return {
      kind: "error",
      message: `course_slots[${index}].end_ts must be an integer greater than start_ts`,
    };
  }
  const category = raw["category"];
  if (!isPublicCategory(category)) {
    return {
      kind: "error",
      message: `course_slots[${index}].category must be an allowed anonymized PublicCategory`,
    };
  }
  return {
    kind: "ok",
    value: {
      slot_id: slotId,
      start_ts: startTs,
      end_ts: endTs,
      category,
    },
  };
}

function parseOptionalBoundedArray<T>(
  raw: unknown,
  field: string,
  maxItems: number,
  itemParser: (item: unknown, index: number) => ParseResult<T>,
): ParseResult<readonly T[]> {
  if (raw === undefined) {
    return { kind: "ok", value: [] };
  }
  if (!Array.isArray(raw)) {
    return { kind: "error", message: `${field} must be an array` };
  }
  if (raw.length > maxItems) {
    return {
      kind: "error",
      message: `${field} exceeds maximum batch size of ${maxItems}`,
    };
  }
  const parsed: T[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const result = itemParser(raw[i], i);
    if (result.kind === "error") {
      return result;
    }
    parsed.push(result.value);
  }
  return { kind: "ok", value: parsed };
}

export function parseIngestBatch(raw: unknown): ParseResult<IngestBatch> {
  if (!isRecord(raw)) {
    return { kind: "error", message: "request body must be a JSON object" };
  }

  let state: MonitorState | undefined;
  const rawState = raw["state"];
  if (rawState !== undefined && rawState !== null) {
    const stateResult = parseMonitorState(rawState);
    if (stateResult.kind === "error") {
      return stateResult;
    }
    state = stateResult.value;
  }

  const samplesResult = parseOptionalBoundedArray(
    raw["samples_2s"],
    "samples_2s",
    MAX_SAMPLES_2S,
    parseSample2s,
  );
  if (samplesResult.kind === "error") {
    return samplesResult;
  }

  const rollupsResult = parseOptionalBoundedArray(
    raw["rollups_1m"],
    "rollups_1m",
    MAX_ROLLUPS_1M,
    parseRollup1m,
  );
  if (rollupsResult.kind === "error") {
    return rollupsResult;
  }

  const slotsResult = parseOptionalBoundedArray(
    raw["course_slots"],
    "course_slots",
    MAX_COURSE_SLOTS,
    parseCourseSlot,
  );
  if (slotsResult.kind === "error") {
    return slotsResult;
  }

  return {
    kind: "ok",
    value: {
      state,
      samples_2s: samplesResult.value,
      rollups_1m: rollupsResult.value,
      course_slots: slotsResult.value,
    },
  };
}

export function parseLiveQuery(
  params: URLSearchParams,
  nowSec: number,
): ParseResult<{ readonly since: number }> {
  const minSince = nowSec - SECONDS_PER_DAY;
  const rawSince = params.get("since");
  if (rawSince === null) {
    const defaultSince = Math.min(
      Math.max(nowSec - DEFAULT_LIVE_WINDOW_SEC, minSince),
      nowSec,
    );
    return { kind: "ok", value: { since: defaultSince } };
  }
  const trimmed = rawSince.trim();
  if (trimmed.length === 0) {
    return { kind: "error", message: "since must be a valid unix timestamp" };
  }
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric)) {
    return { kind: "error", message: "since must be a valid unix timestamp" };
  }
  const clamped = Math.min(Math.max(Math.trunc(numeric), minSince), nowSec);
  return { kind: "ok", value: { since: clamped } };
}

export function parseHistoryQuery(
  params: URLSearchParams,
): ParseResult<{ readonly days: number }> {
  const rawDays = params.get("days");
  if (rawDays === null) {
    return { kind: "ok", value: { days: 7 } };
  }
  const trimmed = rawDays.trim();
  if (trimmed.length === 0 || !/^-?\d+$/.test(trimmed)) {
    return { kind: "error", message: "days must be an integer" };
  }
  const numeric = Number(trimmed);
  if (!Number.isSafeInteger(numeric)) {
    return { kind: "error", message: "days must be an integer" };
  }
  const clamped = Math.min(Math.max(numeric, 1), 30);
  return { kind: "ok", value: { days: clamped } };
}

function parseSqlBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") {
    return value;
  }
  if (value === 1) {
    return true;
  }
  if (value === 0) {
    return false;
  }
  return null;
}

export function parseMonitorStateRow(
  row: Record<string, unknown> | null,
): MonitorState {
  if (row === null) {
    return DEFAULT_MONITOR_STATE;
  }
  const active = parseSqlBoolean(row["active"]);
  const calibrated = parseSqlBoolean(row["calibrated"]);
  const runtimeState = row["runtime_state"];
  const mode = row["mode"];
  const updatedTs = row["updated_ts"];
  const nextWindow = row["next_window_start_ts"];
  const currentWindow = row["current_window_end_ts"];
  const hardwareFloor = row["hardware_floor_dba"];

  if (
    active === null ||
    calibrated === null ||
    !isRuntimeState(runtimeState) ||
    !isOperatorMode(mode) ||
    !isFiniteNumber(updatedTs) ||
    !(nextWindow === null || isFiniteNumber(nextWindow)) ||
    !(currentWindow === null || isFiniteNumber(currentWindow)) ||
    !isFiniteNumber(hardwareFloor)
  ) {
    return DEFAULT_MONITOR_STATE;
  }

  return {
    active,
    runtime_state: runtimeState,
    mode,
    updated_ts: Math.trunc(updatedTs),
    next_window_start_ts: nextWindow === null ? null : Math.trunc(nextWindow),
    current_window_end_ts:
      currentWindow === null ? null : Math.trunc(currentWindow),
    hardware_floor_dba: hardwareFloor,
    calibrated,
  };
}

export function parseSample2sRows(
  rows: readonly Record<string, unknown>[],
): readonly Sample2s[] {
  const out: Sample2s[] = [];
  for (const row of rows) {
    const ts = row["ts"];
    const laeq = row["laeq"];
    const lafmax = row["lafmax"];
    const leqSpeech = row["leq_speech"];
    if (
      isSafeInteger(ts) &&
      isFiniteNumber(laeq) &&
      isFiniteNumber(lafmax) &&
      isFiniteNumber(leqSpeech)
    ) {
      out.push({ ts, laeq, lafmax, leq_speech: leqSpeech });
    }
  }
  return out;
}

export function parseRollup1mRows(
  rows: readonly Record<string, unknown>[],
): readonly Rollup1m[] {
  const out: Rollup1m[] = [];
  for (const row of rows) {
    const minuteTs = row["minute_ts"];
    const laeq = row["laeq"];
    const lafmax = row["lafmax"];
    const leqSpeech = row["leq_speech"];
    const sampleCount = row["sample_count"];
    if (
      isSafeInteger(minuteTs) &&
      isFiniteNumber(laeq) &&
      isFiniteNumber(lafmax) &&
      isFiniteNumber(leqSpeech) &&
      isSafeInteger(sampleCount)
    ) {
      out.push({
        minute_ts: minuteTs,
        laeq,
        lafmax,
        leq_speech: leqSpeech,
        sample_count: sampleCount,
      });
    }
  }
  return out;
}

export function parseCourseSlotRows(
  rows: readonly Record<string, unknown>[],
): readonly PublicCourseSlot[] {
  const out: PublicCourseSlot[] = [];
  for (const row of rows) {
    const slotId = row["slot_id"];
    const startTs = row["start_ts"];
    const endTs = row["end_ts"];
    const category = row["category"];
    if (
      typeof slotId === "string" &&
      isSafeInteger(startTs) &&
      isSafeInteger(endTs) &&
      isPublicCategory(category)
    ) {
      out.push({
        slot_id: slotId,
        start_ts: startTs,
        end_ts: endTs,
        category,
      });
    }
  }
  return out;
}
