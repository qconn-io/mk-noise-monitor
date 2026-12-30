import { computeCourseScorecard, computeQuietBaseline } from "./math.js";
import type {
  D1DatabaseBinding,
  D1Statement,
  Env,
  ErrorPayload,
  HealthPayload,
  HistoryPayload,
  IngestSuccessPayload,
  LivePayload,
  MonitorState,
  PublicCourseSlot,
  Rollup1m,
  Sample2s,
} from "./types.js";
import {
  parseCourseSlotRows,
  parseHistoryQuery,
  parseIngestBatch,
  parseLiveQuery,
  parseMonitorStateRow,
  parseRollup1mRows,
  parseSample2sRows,
} from "./validation.js";

const SECONDS_PER_DAY = 86400;
const BASELINE_WINDOW_DAYS = 7;
const UPCOMING_SLOTS_DAYS = 7;
const MINUTE_CONTEXT_TTL_SEC = 30;

interface CachedMinuteContext {
  readonly cachedAtSec: number;
  readonly baseline: ReturnType<typeof computeQuietBaseline>;
  readonly rollupsToday: readonly Rollup1m[];
  readonly liveCourseSlots: readonly PublicCourseSlot[];
}

const liveMinuteContextCache = new WeakMap<
  D1DatabaseBinding,
  CachedMinuteContext
>();

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
} as const;

function jsonResponse(
  payload:
    | HealthPayload
    | IngestSuccessPayload
    | LivePayload
    | HistoryPayload
    | ErrorPayload,
  status = 200,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
    },
  });
}

function errorResponse(error: string, status: number): Response {
  return jsonResponse({ ok: false, error }, status);
}

// Hashing both tokens to fixed 32-byte SHA-256 digests avoids leaking either content or secret length.
export async function verifyBearerToken(
  authorizationHeader: string | null,
  expectedToken: string | undefined,
): Promise<boolean> {
  if (typeof expectedToken !== "string" || expectedToken.length === 0) {
    return false;
  }
  if (
    authorizationHeader === null ||
    !authorizationHeader.startsWith("Bearer ")
  ) {
    return false;
  }
  const providedToken = authorizationHeader.slice("Bearer ".length);
  if (providedToken.length === 0) {
    return false;
  }

  const encoder = new TextEncoder();
  const providedBytes = encoder.encode(providedToken);
  const expectedBytes = encoder.encode(expectedToken);
  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", providedBytes),
    crypto.subtle.digest("SHA-256", expectedBytes),
  ]);

  const a = new Uint8Array(providedDigest);
  const b = new Uint8Array(expectedDigest);
  let diff = providedBytes.byteLength ^ expectedBytes.byteLength;
  for (let i = 0; i < 32; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

async function queryMonitorState(db: D1DatabaseBinding): Promise<MonitorState> {
  const row = await db
    .prepare(
      `SELECT
        active,
        runtime_state,
        mode,
        updated_ts,
        next_window_start_ts,
        current_window_end_ts,
        hardware_floor_dba,
        calibrated
      FROM monitor_state
      WHERE id = 1`,
    )
    .first();
  return parseMonitorStateRow(row);
}

async function querySamples2s(
  db: D1DatabaseBinding,
  startTs: number,
  endTs: number,
): Promise<readonly Sample2s[]> {
  const result = await db
    .prepare(
      `SELECT ts, laeq, lafmax, leq_speech
       FROM samples_2s
       WHERE ts >= ? AND ts <= ?
       ORDER BY ts ASC`,
    )
    .bind(startTs, endTs)
    .all();
  return parseSample2sRows(result.results);
}

async function queryRollups1m(
  db: D1DatabaseBinding,
  startTs: number,
  endTs: number,
): Promise<readonly Rollup1m[]> {
  const result = await db
    .prepare(
      `SELECT minute_ts, laeq, lafmax, leq_speech, sample_count
       FROM rollups_1m
       WHERE minute_ts >= ? AND minute_ts <= ?
       ORDER BY minute_ts ASC`,
    )
    .bind(startTs, endTs)
    .all();
  return parseRollup1mRows(result.results);
}

async function queryCourseSlots(
  db: D1DatabaseBinding,
  windowStartTs: number,
  windowEndTs: number,
): Promise<readonly PublicCourseSlot[]> {
  const result = await db
    .prepare(
      `SELECT slot_id, start_ts, end_ts, category
       FROM course_slots
       WHERE end_ts >= ? AND start_ts <= ?
       ORDER BY start_ts ASC, slot_id ASC`,
    )
    .bind(windowStartTs, windowEndTs)
    .all();
  return parseCourseSlotRows(result.results);
}

async function handleIngest(
  request: Request,
  env: Env,
  nowSec: number,
): Promise<Response> {
  const authorized = await verifyBearerToken(
    request.headers.get("Authorization"),
    env.INGEST_TOKEN,
  );
  if (!authorized) {
    return errorResponse("unauthorized", 401);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse("invalid json body", 400);
  }

  const parsed = parseIngestBatch(rawBody);
  if (parsed.kind === "error") {
    return errorResponse(parsed.message, 400);
  }

  const batch = parsed.value;
  const statements: D1Statement[] = [];

  if (batch.state !== undefined) {
    statements.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO monitor_state (
          id,
          active,
          runtime_state,
          mode,
          updated_ts,
          next_window_start_ts,
          current_window_end_ts,
          hardware_floor_dba,
          calibrated
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        batch.state.active ? 1 : 0,
        batch.state.runtime_state,
        batch.state.mode,
        batch.state.updated_ts,
        batch.state.next_window_start_ts,
        batch.state.current_window_end_ts,
        batch.state.hardware_floor_dba,
        batch.state.calibrated ? 1 : 0,
      ),
    );
  }

  for (const sample of batch.samples_2s) {
    statements.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO samples_2s (ts, laeq, lafmax, leq_speech)
         VALUES (?, ?, ?, ?)`,
      ).bind(sample.ts, sample.laeq, sample.lafmax, sample.leq_speech),
    );
  }

  for (const rollup of batch.rollups_1m) {
    statements.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO rollups_1m (
          minute_ts,
          laeq,
          lafmax,
          leq_speech,
          sample_count
        ) VALUES (?, ?, ?, ?, ?)`,
      ).bind(
        rollup.minute_ts,
        rollup.laeq,
        rollup.lafmax,
        rollup.leq_speech,
        rollup.sample_count,
      ),
    );
  }

  for (const slot of batch.course_slots) {
    statements.push(
      env.DB.prepare(
        `INSERT OR REPLACE INTO course_slots (
          slot_id,
          start_ts,
          end_ts,
          category
        ) VALUES (?, ?, ?, ?)`,
      ).bind(slot.slot_id, slot.start_ts, slot.end_ts, slot.category),
    );
  }

  const pruneBeforeTs = nowSec - SECONDS_PER_DAY;
  statements.push(
    env.DB.prepare(`DELETE FROM samples_2s WHERE ts < ?`).bind(pruneBeforeTs),
  );

  await env.DB.batch(statements);
  if (batch.rollups_1m.length > 0 || batch.course_slots.length > 0) {
    liveMinuteContextCache.delete(env.DB);
  }

  return jsonResponse({
    ok: true,
    ingested_2s: batch.samples_2s.length,
    ingested_1m: batch.rollups_1m.length,
    ingested_slots: batch.course_slots.length,
  });
}

async function handleLive(
  url: URL,
  env: Env,
  nowSec: number,
): Promise<Response> {
  const query = parseLiveQuery(url.searchParams, nowSec);
  if (query.kind === "error") {
    return errorResponse(query.message, 400);
  }

  const todayStartTs = nowSec - SECONDS_PER_DAY;
  const baselineStartTs = nowSec - BASELINE_WINDOW_DAYS * SECONDS_PER_DAY;
  const slotsEndTs = nowSec + UPCOMING_SLOTS_DAYS * SECONDS_PER_DAY;

  const cached = liveMinuteContextCache.get(env.DB);
  const cacheFresh =
    cached !== undefined &&
    nowSec >= cached.cachedAtSec &&
    nowSec - cached.cachedAtSec < MINUTE_CONTEXT_TTL_SEC;

  if (cacheFresh) {
    const [state, samples2s] = await Promise.all([
      queryMonitorState(env.DB),
      querySamples2s(env.DB, query.value.since, nowSec),
    ]);
    return jsonResponse({
      server_ts: nowSec,
      state,
      baseline: cached.baseline,
      samples_2s: samples2s,
      rollups_today_1m: cached.rollupsToday,
      course_slots: cached.liveCourseSlots,
    });
  }

  const [state, samples2s, rollups7d, slots7d] = await Promise.all([
    queryMonitorState(env.DB),
    querySamples2s(env.DB, query.value.since, nowSec),
    queryRollups1m(env.DB, baselineStartTs, nowSec),
    queryCourseSlots(env.DB, baselineStartTs, slotsEndTs),
  ]);

  const baseline = computeQuietBaseline(rollups7d, slots7d);
  const rollupsToday = rollups7d.filter(
    (rollup) => rollup.minute_ts >= todayStartTs && rollup.minute_ts <= nowSec,
  );
  const liveCourseSlots = slots7d.filter(
    (slot) => slot.end_ts >= todayStartTs && slot.start_ts <= slotsEndTs,
  );
  liveMinuteContextCache.set(env.DB, {
    cachedAtSec: nowSec,
    baseline,
    rollupsToday,
    liveCourseSlots,
  });

  return jsonResponse({
    server_ts: nowSec,
    state,
    baseline,
    samples_2s: samples2s,
    rollups_today_1m: rollupsToday,
    course_slots: liveCourseSlots,
  });
}

async function handleHistory(
  url: URL,
  env: Env,
  nowSec: number,
): Promise<Response> {
  const query = parseHistoryQuery(url.searchParams);
  if (query.kind === "error") {
    return errorResponse(query.message, 400);
  }

  const { days } = query.value;
  const historyStartTs = nowSec - days * SECONDS_PER_DAY;
  const slotsEndTs = nowSec + UPCOMING_SLOTS_DAYS * SECONDS_PER_DAY;

  const [state, rollups, courseSlots] = await Promise.all([
    queryMonitorState(env.DB),
    queryRollups1m(env.DB, historyStartTs, nowSec),
    queryCourseSlots(env.DB, historyStartTs, slotsEndTs),
  ]);

  const baseline = computeQuietBaseline(rollups, courseSlots);
  const courseScorecard = computeCourseScorecard({
    rollups,
    slots: courseSlots,
    globalBaseline: baseline,
  });

  return jsonResponse({
    server_ts: nowSec,
    days,
    state,
    baseline,
    rollups_1m: rollups,
    course_slots: courseSlots,
    course_scorecard: courseScorecard,
  });
}

export interface WorkerOptions {
  readonly nowSec?: () => number;
}

export function createWorkerHandler(options: WorkerOptions = {}) {
  const getNowSec = options.nowSec ?? (() => Math.floor(Date.now() / 1000));

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: CORS_HEADERS,
        });
      }

      const nowSec = getNowSec();
      const url = new URL(request.url);

      try {
        switch (url.pathname) {
          case "/api/v1/health": {
            if (request.method !== "GET") {
              return errorResponse("method not allowed", 405);
            }
            return jsonResponse({ ok: true, server_ts: nowSec });
          }
          case "/api/v1/ingest": {
            if (request.method !== "POST") {
              return errorResponse("method not allowed", 405);
            }
            return await handleIngest(request, env, nowSec);
          }
          case "/api/v1/live": {
            if (request.method !== "GET") {
              return errorResponse("method not allowed", 405);
            }
            return await handleLive(url, env, nowSec);
          }
          case "/api/v1/history": {
            if (request.method !== "GET") {
              return errorResponse("method not allowed", 405);
            }
            return await handleHistory(url, env, nowSec);
          }
          default:
            return errorResponse("not found", 404);
        }
      } catch {
        return errorResponse("internal server error", 500);
      }
    },
  };
}

const worker = createWorkerHandler();
export default worker;
