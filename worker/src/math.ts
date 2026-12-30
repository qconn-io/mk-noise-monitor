import {
  DEFAULT_QUIET_BASELINE,
  type CourseScorecardEntry,
  type CourseStatus,
  type NonEmptyArray,
  type PublicCourseSlot,
  type QuietBaseline,
  type Rollup1m,
} from "./types.js";

const MIN_GLOBAL_PAUSE_MINUTES = 3;
const MIN_LOCAL_PAUSE_MINUTES = 2;
const LOCAL_PAUSE_BEFORE_SEC = 7200;
const LOCAL_PAUSE_AFTER_SEC = 3600;

const BERLIN_HOUR_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Berlin",
  hour: "2-digit",
  hour12: false,
});

function toNonEmptyNumbers(values: readonly number[]): NonEmptyArray<number> | null {
  const first = values[0];
  if (first === undefined) {
    return null;
  }
  return [first, ...values.slice(1)];
}

function toNonEmptyRollups(values: readonly Rollup1m[]): NonEmptyArray<Rollup1m> | null {
  const first = values[0];
  if (first === undefined) {
    return null;
  }
  return [first, ...values.slice(1)];
}

export function round2(value: number): number {
  if (value === 0) {
    return 0;
  }
  const sign = value < 0 ? -1 : 1;
  const scaled = Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100;
  return scaled === 0 ? 0 : sign * scaled;
}

// Rollups average linear acoustic power (10^(L/10)), never arithmetic dB means.
export function computeLogMeanDb(values: NonEmptyArray<number>): number {
  let linearPowerSum = 0;
  for (const db of values) {
    linearPowerSum += 10 ** (db / 10);
  }
  return 10 * Math.log10(linearPowerSum / values.length);
}

// L90 is the level exceeded 90% of the time, equivalent to the 10th percentile.
export function computePercentile10(values: NonEmptyArray<number>): number {
  const sorted = [...values].sort((a, b) => a - b);
  const position = 0.1 * (sorted.length - 1);
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const lower = sorted[lowerIndex] ?? values[0];
  const upper = sorted[upperIndex] ?? lower;
  const weight = position - lowerIndex;
  return lower * (1 - weight) + upper * weight;
}

export function isPauseMinute(
  minuteTs: number,
  slots: readonly PublicCourseSlot[],
): boolean {
  for (const slot of slots) {
    if (minuteTs >= slot.start_ts && minuteTs <= slot.end_ts) {
      return false;
    }
  }
  return true;
}

export function computeQuietBaseline(
  rollups: readonly Rollup1m[],
  slots: readonly PublicCourseSlot[],
): QuietBaseline {
  const pauseRollups = rollups.filter((rollup) =>
    isPauseMinute(rollup.minute_ts, slots),
  );
  if (pauseRollups.length < MIN_GLOBAL_PAUSE_MINUTES) {
    return DEFAULT_QUIET_BASELINE;
  }
  const laeqValues = toNonEmptyNumbers(pauseRollups.map((r) => r.laeq));
  const speechValues = toNonEmptyNumbers(pauseRollups.map((r) => r.leq_speech));
  if (laeqValues === null || speechValues === null) {
    return DEFAULT_QUIET_BASELINE;
  }
  return {
    laeq_l90: round2(computePercentile10(laeqValues)),
    speech_l90: round2(computePercentile10(speechValues)),
    pause_minutes_used: pauseRollups.length,
  };
}

function isBerlinNightMs(timestampMs: number): boolean {
  const formattedHour = BERLIN_HOUR_FORMATTER.format(new Date(timestampMs));
  const hour = Number.parseInt(formattedHour, 10) % 24;
  return hour >= 22 || hour < 6;
}

export function computeTaLimitDba(startTs: number, endTs: number): 25 | 35 {
  const startMs = startTs * 1000;
  const lastMinuteMs = Math.max(startTs, endTs - 60) * 1000;
  if (isBerlinNightMs(startMs) || isBerlinNightMs(lastMinuteMs)) {
    return 25;
  }
  return 35;
}

export function classifyCourseStatus(params: {
  readonly laeq: number;
  readonly lafmax: number;
  readonly speechDeltaDb: number;
  readonly taLimitDba: 25 | 35;
}): CourseStatus {
  const { laeq, lafmax, speechDeltaDb, taLimitDba } = params;
  if (
    laeq > taLimitDba ||
    lafmax > taLimitDba + 10.0 ||
    speechDeltaDb >= 10.0
  ) {
    return "elevated";
  }
  if (speechDeltaDb >= 6.0 || laeq > taLimitDba - 1.0) {
    return "moderate";
  }
  return "ok";
}

function computeSessionPauseBaseline(params: {
  readonly slot: PublicCourseSlot;
  readonly pauseRollups: readonly Rollup1m[];
  readonly globalBaseline: QuietBaseline;
}): { readonly pauseLaeq: number; readonly pauseSpeech: number } {
  const { slot, pauseRollups, globalBaseline } = params;
  const windowStart = slot.start_ts - LOCAL_PAUSE_BEFORE_SEC;
  const windowEnd = slot.end_ts + LOCAL_PAUSE_AFTER_SEC;
  const localPause = pauseRollups.filter(
    (rollup) =>
      rollup.minute_ts >= windowStart && rollup.minute_ts <= windowEnd,
  );
  if (localPause.length < MIN_LOCAL_PAUSE_MINUTES) {
    return {
      pauseLaeq: globalBaseline.laeq_l90,
      pauseSpeech: globalBaseline.speech_l90,
    };
  }
  const laeqValues = toNonEmptyNumbers(localPause.map((r) => r.laeq));
  const speechValues = toNonEmptyNumbers(localPause.map((r) => r.leq_speech));
  if (laeqValues === null || speechValues === null) {
    return {
      pauseLaeq: globalBaseline.laeq_l90,
      pauseSpeech: globalBaseline.speech_l90,
    };
  }
  return {
    pauseLaeq: round2(computePercentile10(laeqValues)),
    pauseSpeech: round2(computePercentile10(speechValues)),
  };
}

export function computeCourseScorecard(params: {
  readonly rollups: readonly Rollup1m[];
  readonly slots: readonly PublicCourseSlot[];
  readonly globalBaseline: QuietBaseline;
}): readonly CourseScorecardEntry[] {
  const { rollups, slots, globalBaseline } = params;
  const pauseRollups = rollups.filter((rollup) =>
    isPauseMinute(rollup.minute_ts, slots),
  );

  const entries: CourseScorecardEntry[] = [];

  for (const slot of slots) {
    const slotRollups = toNonEmptyRollups(
      rollups.filter(
        (rollup) =>
          rollup.minute_ts >= slot.start_ts && rollup.minute_ts < slot.end_ts,
      ),
    );
    if (slotRollups === null) {
      continue;
    }

    const laeqValues: NonEmptyArray<number> = [
      slotRollups[0].laeq,
      ...slotRollups.slice(1).map((r) => r.laeq),
    ];
    const speechValues: NonEmptyArray<number> = [
      slotRollups[0].leq_speech,
      ...slotRollups.slice(1).map((r) => r.leq_speech),
    ];
    let peakLafmax = slotRollups[0].lafmax;
    for (const rollup of slotRollups) {
      if (rollup.lafmax > peakLafmax) {
        peakLafmax = rollup.lafmax;
      }
    }

    const laeq = round2(computeLogMeanDb(laeqValues));
    const leqSpeech = round2(computeLogMeanDb(speechValues));
    const lafmax = round2(peakLafmax);
    const { pauseLaeq, pauseSpeech } = computeSessionPauseBaseline({
      slot,
      pauseRollups,
      globalBaseline,
    });
    const speechDeltaDb = round2(leqSpeech - pauseSpeech);
    const broadbandDeltaDb = round2(laeq - pauseLaeq);
    const taLimitDba = computeTaLimitDba(slot.start_ts, slot.end_ts);
    const status = classifyCourseStatus({
      laeq,
      lafmax,
      speechDeltaDb,
      taLimitDba,
    });

    entries.push({
      slot_id: slot.slot_id,
      start_ts: slot.start_ts,
      end_ts: slot.end_ts,
      category: slot.category,
      minute_count: slotRollups.length,
      laeq,
      lafmax,
      leq_speech: leqSpeech,
      pause_laeq: pauseLaeq,
      pause_speech: pauseSpeech,
      broadband_delta_db: broadbandDeltaDb,
      speech_delta_db: speechDeltaDb,
      ta_limit_dba: taLimitDba,
      status,
    });
  }

  entries.sort(
    (a, b) =>
      b.start_ts - a.start_ts ||
      b.end_ts - a.end_ts ||
      a.slot_id.localeCompare(b.slot_id),
  );
  return entries;
}
