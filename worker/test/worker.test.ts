import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createWorkerHandler } from "../src/index.js";
import type {
  CourseScorecardEntry,
  CourseStatus,
  D1DatabaseBinding,
  D1QueryResult,
  D1Statement,
  Env,
  HistoryPayload,
  LivePayload,
  QuietBaseline,
  SqlBindValue,
} from "../src/types.js";
import {
  isFiniteNumber,
  isPublicCategory,
  isRecord,
  isSafeInteger,
  parseCourseSlotRows,
  parseMonitorState,
  parseRollup1mRows,
  parseSample2sRows,
} from "../src/validation.js";

const MIGRATION_PATH = resolve(
  import.meta.dirname,
  "../migrations/0001_init.sql",
);
const MIGRATION_SQL = readFileSync(MIGRATION_PATH, "utf8");
const TEST_TOKEN = "test-secret-ingest-token-9f8e7d6c";

function copyRow(rawRow: unknown): Record<string, unknown> | null {
  if (typeof rawRow !== "object" || rawRow === null) {
    return null;
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawRow)) {
    copy[key] = value;
  }
  return copy;
}

class SqliteD1Statement implements D1Statement {
  private readonly db: DatabaseSync;
  private readonly query: string;
  private readonly params: readonly SqlBindValue[];

  constructor(
    db: DatabaseSync,
    query: string,
    params: readonly SqlBindValue[] = [],
  ) {
    this.db = db;
    this.query = query;
    this.params = params;
  }

  bind(...values: SqlBindValue[]): D1Statement {
    return new SqliteD1Statement(this.db, this.query, values);
  }

  async all(): Promise<D1QueryResult> {
    const rawRows: unknown[] = this.db
      .prepare(this.query)
      .all(...this.params);
    const results: Record<string, unknown>[] = [];
    for (const rawRow of rawRows) {
      const parsed = copyRow(rawRow);
      if (parsed !== null) {
        results.push(parsed);
      }
    }
    return { results };
  }

  async first(): Promise<Record<string, unknown> | null> {
    const rawRow: unknown = this.db.prepare(this.query).get(...this.params);
    return copyRow(rawRow);
  }

  async run(): Promise<unknown> {
    return this.db.prepare(this.query).run(...this.params);
  }
}

class SqliteD1Database implements D1DatabaseBinding {
  readonly sqlite: DatabaseSync;

  constructor() {
    this.sqlite = new DatabaseSync(":memory:");
    this.sqlite.exec(MIGRATION_SQL);
  }

  prepare(query: string): D1Statement {
    return new SqliteD1Statement(this.sqlite, query);
  }

  async batch(statements: D1Statement[]): Promise<unknown[]> {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const outputs: unknown[] = [];
      for (const statement of statements) {
        outputs.push(await statement.run());
      }
      this.sqlite.exec("COMMIT");
      return outputs;
    } catch (err) {
      this.sqlite.exec("ROLLBACK");
      throw err;
    }
  }

  async exec(query: string): Promise<unknown> {
    this.sqlite.exec(query);
    return { ok: true };
  }
}

function createHarness(initialNowSec = 1_736_950_800) {
  let currentNowSec = initialNowSec;
  const db = new SqliteD1Database();
  const env: Env = {
    DB: db,
    INGEST_TOKEN: TEST_TOKEN,
  };
  const handler = createWorkerHandler({
    nowSec: () => currentNowSec,
  });

  async function request(
    path: string,
    init?: RequestInit,
    customEnv: Env = env,
  ): Promise<Response> {
    const req = new Request(`https://noise-api.example${path}`, init);
    return handler.fetch(req, customEnv);
  }

  async function ingest(
    body: unknown,
    token: string | null = TEST_TOKEN,
    customEnv: Env = env,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token !== null) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return request(
      "/api/v1/ingest",
      {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      },
      customEnv,
    );
  }

  return {
    db,
    env,
    request,
    ingest,
    setNowSec(next: number) {
      currentNowSec = next;
    },
  };
}

function expectCorsHeaders(response: Response): void {
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
    "GET, POST, OPTIONS",
  );
  expect(response.headers.get("Access-Control-Allow-Headers")).toBe(
    "Content-Type, Authorization",
  );
}

function isCourseStatus(value: unknown): value is CourseStatus {
  return value === "ok" || value === "moderate" || value === "elevated";
}

function isTaLimit(value: unknown): value is 25 | 35 {
  return value === 25 || value === 35;
}

function parseBaseline(raw: unknown): QuietBaseline {
  if (!isRecord(raw)) {
    throw new Error("expected baseline object");
  }
  const laeq = raw["laeq_l90"];
  const speech = raw["speech_l90"];
  const count = raw["pause_minutes_used"];
  if (!isFiniteNumber(laeq) || !isFiniteNumber(speech) || !isSafeInteger(count)) {
    throw new Error("invalid baseline fields");
  }
  return {
    laeq_l90: laeq,
    speech_l90: speech,
    pause_minutes_used: count,
  };
}

function parseRecordArray(raw: unknown): readonly Record<string, unknown>[] {
  if (!Array.isArray(raw)) {
    throw new Error("expected array");
  }
  const out: Record<string, unknown>[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      throw new Error("expected object item");
    }
    out.push(item);
  }
  return out;
}

function parseScorecardEntries(raw: unknown): readonly CourseScorecardEntry[] {
  const rows = parseRecordArray(raw);
  return rows.map((row) => {
    const slotId = row["slot_id"];
    const startTs = row["start_ts"];
    const endTs = row["end_ts"];
    const category = row["category"];
    const minuteCount = row["minute_count"];
    const laeq = row["laeq"];
    const lafmax = row["lafmax"];
    const leqSpeech = row["leq_speech"];
    const pauseLaeq = row["pause_laeq"];
    const pauseSpeech = row["pause_speech"];
    const broadbandDelta = row["broadband_delta_db"];
    const speechDelta = row["speech_delta_db"];
    const taLimit = row["ta_limit_dba"];
    const status = row["status"];
    if (
      typeof slotId !== "string" ||
      !isSafeInteger(startTs) ||
      !isSafeInteger(endTs) ||
      !isPublicCategory(category) ||
      !isSafeInteger(minuteCount) ||
      !isFiniteNumber(laeq) ||
      !isFiniteNumber(lafmax) ||
      !isFiniteNumber(leqSpeech) ||
      !isFiniteNumber(pauseLaeq) ||
      !isFiniteNumber(pauseSpeech) ||
      !isFiniteNumber(broadbandDelta) ||
      !isFiniteNumber(speechDelta) ||
      !isTaLimit(taLimit) ||
      !isCourseStatus(status)
    ) {
      throw new Error("invalid scorecard entry");
    }
    return {
      slot_id: slotId,
      start_ts: startTs,
      end_ts: endTs,
      category,
      minute_count: minuteCount,
      laeq,
      lafmax,
      leq_speech: leqSpeech,
      pause_laeq: pauseLaeq,
      pause_speech: pauseSpeech,
      broadband_delta_db: broadbandDelta,
      speech_delta_db: speechDelta,
      ta_limit_dba: taLimit,
      status,
    };
  });
}

async function readLivePayload(response: Response): Promise<LivePayload> {
  const raw: unknown = await response.json();
  if (!isRecord(raw) || !isSafeInteger(raw["server_ts"])) {
    throw new Error("invalid live payload");
  }
  const stateResult = parseMonitorState(raw["state"]);
  if (stateResult.kind === "error") {
    throw new Error(stateResult.message);
  }
  return {
    server_ts: raw["server_ts"],
    state: stateResult.value,
    baseline: parseBaseline(raw["baseline"]),
    samples_2s: parseSample2sRows(parseRecordArray(raw["samples_2s"])),
    rollups_today_1m: parseRollup1mRows(
      parseRecordArray(raw["rollups_today_1m"]),
    ),
    course_slots: parseCourseSlotRows(parseRecordArray(raw["course_slots"])),
  };
}

async function readHistoryPayload(response: Response): Promise<HistoryPayload> {
  const raw: unknown = await response.json();
  if (
    !isRecord(raw) ||
    !isSafeInteger(raw["server_ts"]) ||
    !isSafeInteger(raw["days"])
  ) {
    throw new Error("invalid history payload");
  }
  const stateResult = parseMonitorState(raw["state"]);
  if (stateResult.kind === "error") {
    throw new Error(stateResult.message);
  }
  return {
    server_ts: raw["server_ts"],
    days: raw["days"],
    state: stateResult.value,
    baseline: parseBaseline(raw["baseline"]),
    rollups_1m: parseRollup1mRows(parseRecordArray(raw["rollups_1m"])),
    course_slots: parseCourseSlotRows(parseRecordArray(raw["course_slots"])),
    course_scorecard: parseScorecardEntries(raw["course_scorecard"]),
  };
}

describe("mk-noise-api Cloudflare Worker + D1", () => {
  it("returns CORS headers on OPTIONS preflight, health check, and error responses", async () => {
    const { request } = createHarness(1_736_950_800);

    const preflight = await request("/api/v1/ingest", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expectCorsHeaders(preflight);

    const health = await request("/api/v1/health");
    expect(health.status).toBe(200);
    expectCorsHeaders(health);
    expect(await health.json()).toEqual({
      ok: true,
      server_ts: 1_736_950_800,
    });

    const notFound = await request("/api/v1/unknown");
    expect(notFound.status).toBe(404);
    expectCorsHeaders(notFound);

    const wrongMethod = await request("/api/v1/ingest", { method: "GET" });
    expect(wrongMethod.status).toBe(405);
    expectCorsHeaders(wrongMethod);
  });

  it("enforces Bearer token authentication with 401 on missing, empty, or mismatched tokens", async () => {
    const { ingest, request, db } = createHarness();

    const missingHeader = await ingest({ samples_2s: [] }, null);
    expect(missingHeader.status).toBe(401);
    expectCorsHeaders(missingHeader);
    expect(await missingHeader.json()).toEqual({
      ok: false,
      error: "unauthorized",
    });

    const emptyToken = await ingest({ samples_2s: [] }, "");
    expect(emptyToken.status).toBe(401);

    const shortWrongToken = await ingest({ samples_2s: [] }, "wrong");
    expect(shortWrongToken.status).toBe(401);

    const sameLengthWrongToken = await ingest(
      { samples_2s: [] },
      "test-secret-ingest-token-9f8e7d6d",
    );
    expect(sameLengthWrongToken.status).toBe(401);

    const basicScheme = await request("/api/v1/ingest", {
      method: "POST",
      headers: {
        Authorization: `Basic ${TEST_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(basicScheme.status).toBe(401);

    const unconfiguredEnv = await ingest({}, TEST_TOKEN, {
      DB: db,
      INGEST_TOKEN: "",
    });
    expect(unconfiguredEnv.status).toBe(401);

    const valid = await ingest({});
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({
      ok: true,
      ingested_2s: 0,
      ingested_1m: 0,
      ingested_slots: 0,
    });
  });

  it("rejects un-anonymized course slot categories with 400 Bad Request", async () => {
    const { ingest, db } = createHarness(1_736_950_800);

    for (const forbiddenCategory of [
      "downtown-venue",
      "Downtown Studio",
      "Power Pilates Branding",
      "Hauptstrasse 10",
      "",
    ]) {
      const response = await ingest({
        course_slots: [
          {
            slot_id: "slot-leak-attempt",
            start_ts: 1_736_950_800,
            end_ts: 1_736_954_400,
            category: forbiddenCategory,
          },
        ],
      });
      expect(response.status).toBe(400);
      expectCorsHeaders(response);
      const payload: unknown = await response.json();
      expect(payload).toMatchObject({ ok: false });
    }

    const storedSlots = await db
      .prepare("SELECT COUNT(*) AS cnt FROM course_slots")
      .first();
    expect(storedSlots?.["cnt"]).toBe(0);

    const badWindow = await ingest({
      course_slots: [
        {
          slot_id: "slot-inverted",
          start_ts: 1_736_954_400,
          end_ts: 1_736_950_800,
          category: "Yoga Session",
        },
      ],
    });
    expect(badWindow.status).toBe(400);

    const validCategories = [
      "Fitness Session",
      "Pilates Session",
      "Yoga Session",
      "Functional Training",
      "Mindfulness Session",
      "Scheduled Session",
    ] as const;

    const validResponse = await ingest({
      course_slots: validCategories.map((category, idx) => ({
        slot_id: `slot-valid-${idx}`,
        start_ts: 1_736_950_800 + idx * 3600,
        end_ts: 1_736_950_800 + (idx + 1) * 3600,
        category,
      })),
    });
    expect(validResponse.status).toBe(200);
    const okJson: unknown = await validResponse.json();
    expect(okJson).toEqual({
      ok: true,
      ingested_2s: 0,
      ingested_1m: 0,
      ingested_slots: 6,
    });
  });

  it("performs idempotent duplicate upserts across state, samples_2s, rollups_1m, and course_slots", async () => {
    const nowSec = 1_736_950_800;
    const { ingest, request } = createHarness(nowSec);

    const batchPayload = {
      state: {
        active: true,
        runtime_state: "CAPTURING",
        mode: "AUTO",
        updated_ts: nowSec,
        next_window_start_ts: null,
        current_window_end_ts: nowSec + 3600,
        hardware_floor_dba: 29.5,
        calibrated: false,
      },
      samples_2s: [
        { ts: nowSec - 4, laeq: 34.2, lafmax: 39.1, leq_speech: 27.4 },
        { ts: nowSec - 2, laeq: 35.0, lafmax: 40.2, leq_speech: 28.0 },
      ],
      rollups_1m: [
        {
          minute_ts: nowSec - 60,
          laeq: 34.6,
          lafmax: 40.2,
          leq_speech: 27.7,
          sample_count: 30,
        },
      ],
      course_slots: [
        {
          slot_id: "slot-morning-1",
          start_ts: nowSec - 1800,
          end_ts: nowSec + 1800,
          category: "Pilates Session",
        },
      ],
    };

    const first = await ingest(batchPayload);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      ok: true,
      ingested_2s: 2,
      ingested_1m: 1,
      ingested_slots: 1,
    });

    const duplicateRetry = await ingest(batchPayload);
    expect(duplicateRetry.status).toBe(200);

    const updatedRetry = await ingest({
      ...batchPayload,
      state: {
        ...batchPayload.state,
        calibrated: true,
        hardware_floor_dba: 28.9,
      },
      samples_2s: [
        { ts: nowSec - 4, laeq: 36.5, lafmax: 41.0, leq_speech: 29.1 },
      ],
      course_slots: [
        {
          slot_id: "slot-morning-1",
          start_ts: nowSec - 1800,
          end_ts: nowSec + 1800,
          category: "Yoga Session",
        },
      ],
    });
    expect(updatedRetry.status).toBe(200);

    const liveRes = await request("/api/v1/live");
    expect(liveRes.status).toBe(200);
    const live = await readLivePayload(liveRes);

    expect(live.state.calibrated).toBe(true);
    expect(live.state.hardware_floor_dba).toBe(28.9);
    expect(live.samples_2s).toHaveLength(2);
    expect(live.samples_2s[0]?.laeq).toBe(36.5);
    expect(live.rollups_today_1m).toHaveLength(1);
    expect(live.course_slots).toHaveLength(1);
    expect(live.course_slots[0]?.category).toBe("Yoga Session");
  });

  it("prunes samples_2s older than 24 hours on ingest while retaining 1-minute rollups", async () => {
    const day1Now = 1_736_950_800;
    const { ingest, db, setNowSec } = createHarness(day1Now);

    const firstIngest = await ingest({
      samples_2s: [
        { ts: day1Now - 120, laeq: 31.0, lafmax: 33.0, leq_speech: 24.0 },
        { ts: day1Now - 60, laeq: 32.0, lafmax: 34.0, leq_speech: 25.0 },
      ],
      rollups_1m: [
        {
          minute_ts: day1Now - 120,
          laeq: 31.5,
          lafmax: 34.0,
          leq_speech: 24.5,
          sample_count: 30,
        },
      ],
    });
    expect(firstIngest.status).toBe(200);

    const day2Now = day1Now + 86400 - 90;
    setNowSec(day2Now);

    const secondIngest = await ingest({
      samples_2s: [
        { ts: day2Now - 2, laeq: 33.0, lafmax: 35.0, leq_speech: 26.0 },
      ],
    });
    expect(secondIngest.status).toBe(200);

    const remainingSamples = await db
      .prepare("SELECT ts FROM samples_2s ORDER BY ts ASC")
      .all();
    expect(remainingSamples.results.map((r) => r["ts"])).toEqual([
      day1Now - 60,
      day2Now - 2,
    ]);

    const remainingRollups = await db
      .prepare("SELECT minute_ts FROM rollups_1m")
      .all();
    expect(remainingRollups.results).toHaveLength(1);
  });

  it("computes pause L90 quiet baseline excluding active course slots and falls back when < 3 pause minutes exist", async () => {
    const nowSec = 1_736_950_800;
    const { ingest, request } = createHarness(nowSec);

    await ingest({
      course_slots: [
        {
          slot_id: "slot-loud",
          start_ts: nowSec - 3600,
          end_ts: nowSec - 1800,
          category: "Functional Training",
        },
      ],
      rollups_1m: [
        {
          minute_ts: nowSec - 3540,
          laeq: 58.0,
          lafmax: 68.0,
          leq_speech: 52.0,
          sample_count: 30,
        },
        {
          minute_ts: nowSec - 120,
          laeq: 30.0,
          lafmax: 33.0,
          leq_speech: 23.0,
          sample_count: 30,
        },
        {
          minute_ts: nowSec - 60,
          laeq: 31.0,
          lafmax: 34.0,
          leq_speech: 24.0,
          sample_count: 30,
        },
      ],
    });

    const fallbackRes = await request("/api/v1/live");
    const fallbackLive = await readLivePayload(fallbackRes);
    expect(fallbackLive.baseline).toEqual({
      laeq_l90: 31.8,
      speech_l90: 25.0,
      pause_minutes_used: 0,
    });

    const pauseRollups = Array.from({ length: 9 }, (_, i) => ({
      minute_ts: nowSec - 2 * 86400 + i * 60,
      laeq: 32.0 + i,
      lafmax: 36.0 + i,
      leq_speech: 25.0 + i,
      sample_count: 30,
    }));
    await ingest({ rollups_1m: pauseRollups });

    const computedRes = await request("/api/v1/live");
    const computedLive = await readLivePayload(computedRes);
    expect(computedLive.baseline).toEqual({
      laeq_l90: 31.0,
      speech_l90: 24.0,
      pause_minutes_used: 11,
    });
    expect(computedLive.rollups_today_1m).toHaveLength(3);
  });

  it("computes logarithmic 10*log10 course scorecard averages, local pause baselines, and Europe/Berlin 35/25 dB(A) day/night TA limits", async () => {
    const nowSec = Math.floor(Date.parse("2025-01-15T23:30:00Z") / 1000);
    const { ingest, request } = createHarness(nowSec);

    const dayStart = Math.floor(Date.parse("2025-01-15T13:00:00Z") / 1000);
    const dayEnd = Math.floor(Date.parse("2025-01-15T14:00:00Z") / 1000);

    // Ends at 22:00 CET; (end_ts - 60) is 21:59 CET so both endpoints remain in daytime (35 dB(A)).
    const preNightStart = Math.floor(Date.parse("2025-01-15T20:00:00Z") / 1000);
    const preNightEnd = Math.floor(Date.parse("2025-01-15T21:00:00Z") / 1000);

    const nightStart = Math.floor(Date.parse("2025-01-15T20:30:00Z") / 1000);
    const nightEnd = Math.floor(Date.parse("2025-01-15T21:15:00Z") / 1000);

    const earlyStart = Math.floor(Date.parse("2025-01-15T04:30:00Z") / 1000);
    const earlyEnd = Math.floor(Date.parse("2025-01-15T05:15:00Z") / 1000);

    const futureStart = Math.floor(Date.parse("2025-01-16T10:00:00Z") / 1000);
    const futureEnd = Math.floor(Date.parse("2025-01-16T11:00:00Z") / 1000);

    const res = await ingest({
      course_slots: [
        {
          slot_id: "slot-day",
          start_ts: dayStart,
          end_ts: dayEnd,
          category: "Pilates Session",
        },
        {
          slot_id: "slot-prenight",
          start_ts: preNightStart,
          end_ts: preNightEnd,
          category: "Yoga Session",
        },
        {
          slot_id: "slot-night",
          start_ts: nightStart,
          end_ts: nightEnd,
          category: "Mindfulness Session",
        },
        {
          slot_id: "slot-early",
          start_ts: earlyStart,
          end_ts: earlyEnd,
          category: "Fitness Session",
        },
        {
          slot_id: "slot-future",
          start_ts: futureStart,
          end_ts: futureEnd,
          category: "Scheduled Session",
        },
      ],
      rollups_1m: [
        {
          minute_ts: dayStart - 600,
          laeq: 30.0,
          lafmax: 33.0,
          leq_speech: 22.0,
          sample_count: 30,
        },
        {
          minute_ts: dayStart - 540,
          laeq: 30.0,
          lafmax: 33.0,
          leq_speech: 22.0,
          sample_count: 30,
        },
        {
          minute_ts: dayStart - 480,
          laeq: 30.0,
          lafmax: 33.0,
          leq_speech: 22.0,
          sample_count: 30,
        },
        {
          minute_ts: dayStart,
          laeq: 30.0,
          lafmax: 36.0,
          leq_speech: 26.0,
          sample_count: 30,
        },
        {
          minute_ts: dayStart + 60,
          laeq: 40.0,
          lafmax: 44.5,
          leq_speech: 30.0,
          sample_count: 30,
        },
        {
          minute_ts: preNightStart,
          laeq: 33.0,
          lafmax: 38.0,
          leq_speech: 28.5,
          sample_count: 30,
        },
        {
          minute_ts: nightEnd - 120,
          laeq: 26.2,
          lafmax: 31.0,
          leq_speech: 23.0,
          sample_count: 30,
        },
        {
          minute_ts: earlyStart,
          laeq: 23.5,
          lafmax: 30.0,
          leq_speech: 23.0,
          sample_count: 30,
        },
      ],
    });
    expect(res.status).toBe(200);

    const historyRes = await request("/api/v1/history?days=7");
    expect(historyRes.status).toBe(200);
    expectCorsHeaders(historyRes);
    const history = await readHistoryPayload(historyRes);

    expect(history.days).toBe(7);
    expect(history.baseline).toEqual({
      laeq_l90: 30.0,
      speech_l90: 22.0,
      pause_minutes_used: 3,
    });
    expect(history.course_slots).toHaveLength(5);
    expect(history.course_scorecard).toHaveLength(4);

    expect(history.course_scorecard.map((s) => s.slot_id)).toEqual([
      "slot-night",
      "slot-prenight",
      "slot-day",
      "slot-early",
    ]);

    const dayCard = history.course_scorecard.find(
      (s) => s.slot_id === "slot-day",
    );
    expect(dayCard).toBeDefined();
    expect(dayCard?.laeq).toBe(37.4);
    expect(dayCard?.lafmax).toBe(44.5);
    expect(dayCard?.leq_speech).toBe(28.45);
    expect(dayCard?.pause_laeq).toBe(30.0);
    expect(dayCard?.pause_speech).toBe(22.0);
    expect(dayCard?.broadband_delta_db).toBe(7.4);
    expect(dayCard?.speech_delta_db).toBe(6.45);
    expect(dayCard?.ta_limit_dba).toBe(35);
    expect(dayCard?.status).toBe("elevated");

    const preNightCard = history.course_scorecard.find(
      (s) => s.slot_id === "slot-prenight",
    );
    expect(preNightCard?.ta_limit_dba).toBe(35);
    expect(preNightCard?.speech_delta_db).toBe(6.5);
    expect(preNightCard?.status).toBe("moderate");

    const nightCard = history.course_scorecard.find(
      (s) => s.slot_id === "slot-night",
    );
    expect(nightCard?.ta_limit_dba).toBe(25);
    expect(nightCard?.status).toBe("elevated");

    const earlyCard = history.course_scorecard.find(
      (s) => s.slot_id === "slot-early",
    );
    expect(earlyCard?.ta_limit_dba).toBe(25);
    expect(earlyCard?.status).toBe("ok");
  });

  it("handles CEST summer Europe/Berlin timezone offset and query parameter clamping", async () => {
    const summerNightStart = Math.floor(
      Date.parse("2025-07-15T20:00:00Z") / 1000,
    );
    const summerNightEnd = Math.floor(
      Date.parse("2025-07-15T20:45:00Z") / 1000,
    );
    const { ingest, request } = createHarness(summerNightEnd + 300);

    await ingest({
      course_slots: [
        {
          slot_id: "slot-cest-22",
          start_ts: summerNightStart,
          end_ts: summerNightEnd,
          category: "Yoga Session",
        },
      ],
      rollups_1m: [
        {
          minute_ts: summerNightStart,
          laeq: 24.0,
          lafmax: 29.0,
          leq_speech: 21.0,
          sample_count: 30,
        },
      ],
    });

    const clampedHigh = await request("/api/v1/history?days=99");
    const highBody = await readHistoryPayload(clampedHigh);
    expect(highBody.days).toBe(30);
    expect(highBody.course_scorecard[0]?.ta_limit_dba).toBe(25);

    const clampedLow = await request("/api/v1/history?days=0");
    const lowBody = await readHistoryPayload(clampedLow);
    expect(lowBody.days).toBe(1);

    const invalidDays = await request("/api/v1/history?days=abc");
    expect(invalidDays.status).toBe(400);

    const invalidSince = await request("/api/v1/live?since=not-a-ts");
    expect(invalidSince.status).toBe(400);
  });
});
