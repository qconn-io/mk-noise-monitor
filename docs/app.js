(function () {
  "use strict";

  const RANGE_SPECS = {
    live: { key: "live", windowSec: 7200, daysParam: 1, stepSec: 2, maxGapSec: 16, autoPoll: true },
    today: { key: "today", windowSec: 86400, daysParam: 1, stepSec: 60, maxGapSec: 210, autoPoll: true },
    "7d": { key: "7d", windowSec: 7 * 86400, daysParam: 7, stepSec: 60, maxGapSec: 240, autoPoll: false },
    "14d": { key: "14d", windowSec: 14 * 86400, daysParam: 14, stepSec: 60, maxGapSec: 240, autoPoll: false }
  };

  const DEFAULT_HARDWARE_FLOOR_DBA = 29.5;
  const VOICE_NOTICEABLE_DB = 6.0;
  const VOICE_ACTION_DB = 10.0;

  function parseRuntimeConfig() {
    const rawCfg = window.MK_NOISE_CONFIG && typeof window.MK_NOISE_CONFIG === "object"
      ? window.MK_NOISE_CONFIG
      : {};
    const params = new URLSearchParams(window.location.search);
    const apiOverride = params.get("api");
    const rawBase = (apiOverride && apiOverride.trim()) || String(rawCfg.apiBaseUrl || "http://127.0.0.1:8787");
    const pollMs = Number(rawCfg.livePollMs);
    return {
      apiBaseUrl: rawBase.replace(/\/+$/, ""),
      livePollMs: Number.isFinite(pollMs) && pollMs >= 1000 ? pollMs : 5000,
      timezone: String(rawCfg.timezone || "Europe/Berlin"),
      demoMode: params.get("demo") === "1"
    };
  }

  const CONFIG = parseRuntimeConfig();

  const dtfParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: CONFIG.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });

  const dtfDateShort = new Intl.DateTimeFormat("de-DE", {
    timeZone: CONFIG.timezone,
    weekday: "short",
    day: "2-digit",
    month: "2-digit"
  });

  const dtfDateFull = new Intl.DateTimeFormat("de-DE", {
    timeZone: CONFIG.timezone,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  });

  const dtfTimeHM = new Intl.DateTimeFormat("de-DE", {
    timeZone: CONFIG.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });

  const dtfTimeHMS = new Intl.DateTimeFormat("de-DE", {
    timeZone: CONFIG.timezone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });

  const dtfZoneShort = new Intl.DateTimeFormat("en-GB", {
    timeZone: CONFIG.timezone,
    timeZoneName: "short"
  });

  function getBerlinParts(tsSec) {
    const parts = dtfParts.formatToParts(new Date(tsSec * 1000));
    const map = {};
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.type !== "literal") {
        map[p.type] = p.value;
      }
    }
    return {
      year: Number(map.year),
      month: Number(map.month),
      day: Number(map.day),
      hour: Number(map.hour) % 24,
      minute: Number(map.minute),
      second: Number(map.second),
      weekday: map.weekday || ""
    };
  }

  function getZoneAbbrev(tsSec) {
    const parts = dtfZoneShort.formatToParts(new Date(tsSec * 1000));
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].type === "timeZoneName") {
        return parts[i].value;
      }
    }
    return "CET";
  }

  function berlinWallToEpoch(year, month, day, hour, minute) {
    let guessMs = Date.UTC(year, month - 1, day, hour, minute, 0);
    for (let pass = 0; pass < 2; pass++) {
      const p = getBerlinParts(Math.floor(guessMs / 1000));
      const shownUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      guessMs -= shownUtcMs - guessMs;
    }
    return Math.floor(guessMs / 1000);
  }

  function formatHM(tsSec) {
    return dtfTimeHM.format(new Date(tsSec * 1000));
  }

  function formatHMS(tsSec) {
    return dtfTimeHMS.format(new Date(tsSec * 1000));
  }

  function formatCursorTime(tsSec, includeSeconds) {
    const d = new Date(tsSec * 1000);
    const datePart = dtfDateShort.format(d);
    const timePart = includeSeconds ? dtfTimeHMS.format(d) : dtfTimeHM.format(d);
    return datePart + " · " + timePart + " " + getZoneAbbrev(tsSec);
  }

  function formatWindowRange(startTs, endTs, includeDate) {
    const s = new Date(startTs * 1000);
    const e = new Date(endTs * 1000);
    const range = dtfTimeHM.format(s) + "–" + dtfTimeHM.format(e);
    return includeDate ? dtfDateShort.format(s) + " · " + range : range;
  }

  function taSpecAt(tsSec) {
    const hour = getBerlinParts(tsSec).hour;
    const isDay = hour >= 6 && hour < 22;
    return isDay
      ? { limitDba: 35.0, peakLimitDba: 45.0, periodLabel: "Day 06:00–22:00 (TA Lärm)" }
      : { limitDba: 25.0, peakLimitDba: 35.0, periodLabel: "Night 22:00–06:00 (TA Lärm)" };
  }

  function findTaTransitions(startTs, endTs) {
    const pStart = getBerlinParts(startTs - 86400);
    const dayCount = Math.ceil((endTs - startTs) / 86400) + 3;
    const points = [];
    for (let d = 0; d < dayCount; d++) {
      const t06 = berlinWallToEpoch(pStart.year, pStart.month, pStart.day + d, 6, 0);
      const t22 = berlinWallToEpoch(pStart.year, pStart.month, pStart.day + d, 22, 0);
      if (t06 > startTs && t06 < endTs) {
        points.push(t06);
      }
      if (t22 > startTs && t22 < endTs) {
        points.push(t22);
      }
    }
    points.sort(function (a, b) { return a - b; });
    return points;
  }

  function classifyVoiceDelta(deltaDb) {
    if (!Number.isFinite(deltaDb)) {
      return { tone: "tone-neutral", label: "Awaiting baseline", shortLabel: "—" };
    }
    if (deltaDb < VOICE_NOTICEABLE_DB) {
      return { tone: "tone-good", label: "Within target", shortLabel: "Within target" };
    }
    if (deltaDb < VOICE_ACTION_DB) {
      return { tone: "tone-noticeable", label: "Noticeable voice band", shortLabel: "Noticeable voice band" };
    }
    return { tone: "tone-action", label: "Reduce mic / voice projection", shortLabel: "Reduce mic / voice projection" };
  }

  function formatDb(val, digits) {
    const d = digits == null ? 1 : digits;
    return Number.isFinite(val) ? val.toFixed(d) : "—";
  }

  function formatSignedDb(val) {
    if (!Number.isFinite(val)) {
      return "—";
    }
    return (val >= 0 ? "+" : "") + val.toFixed(1);
  }

  function energyAverageDb(values) {
    let sumLin = 0;
    let count = 0;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (Number.isFinite(v)) {
        sumLin += Math.pow(10, v / 10);
        count++;
      }
    }
    return count > 0 ? 10 * Math.log10(sumLin / count) : null;
  }

  function toFiniteOrNull(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== "object") {
      return null;
    }
    return {
      active: Boolean(raw.active),
      runtime_state: String(raw.runtime_state || (raw.active ? "CAPTURING" : "IDLE_SCHEDULE")),
      mode: String(raw.mode || "AUTO"),
      updated_ts: toFiniteOrNull(raw.updated_ts),
      next_window_start_ts: toFiniteOrNull(raw.next_window_start_ts),
      current_window_end_ts: toFiniteOrNull(raw.current_window_end_ts),
      hardware_floor_dba: toFiniteOrNull(raw.hardware_floor_dba) ?? DEFAULT_HARDWARE_FLOOR_DBA,
      calibrated: Boolean(raw.calibrated)
    };
  }

  function normalizeBaseline(raw) {
    if (!raw || typeof raw !== "object") {
      return { laeq_l90: null, speech_l90: null, pause_minutes_used: 0 };
    }
    return {
      laeq_l90: toFiniteOrNull(raw.laeq_l90),
      speech_l90: toFiniteOrNull(raw.speech_l90),
      pause_minutes_used: toFiniteOrNull(raw.pause_minutes_used) ?? 0
    };
  }

  function sanitizeCategory(raw) {
    const allowed = [
      "Fitness Session",
      "Pilates Session",
      "Yoga Session",
      "Functional Training",
      "Mindfulness Session",
      "Scheduled Session"
    ];
    const s = String(raw || "").trim();
    return allowed.indexOf(s) !== -1 ? s : "Scheduled Session";
  }

  function normalizeSlots(list) {
    if (!Array.isArray(list)) {
      return [];
    }
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item !== "object") continue;
      const startTs = toFiniteOrNull(item.start_ts);
      const endTs = toFiniteOrNull(item.end_ts);
      if (startTs == null || endTs == null || endTs <= startTs) continue;
      out.push({
        slot_id: String(item.slot_id || startTs),
        start_ts: startTs,
        end_ts: endTs,
        category: sanitizeCategory(item.category)
      });
    }
    out.sort(function (a, b) { return a.start_ts - b.start_ts; });
    return out;
  }

  function normalizeSamples2s(list) {
    if (!Array.isArray(list)) {
      return [];
    }
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s || typeof s !== "object") continue;
      const ts = toFiniteOrNull(s.ts);
      const laeq = toFiniteOrNull(s.laeq);
      if (ts == null || laeq == null) continue;
      out.push({
        ts: ts,
        laeq: laeq,
        lafmax: toFiniteOrNull(s.lafmax) ?? laeq,
        leq_speech: toFiniteOrNull(s.leq_speech)
      });
    }
    out.sort(function (a, b) { return a.ts - b.ts; });
    return out;
  }

  function normalizeRollups1m(list) {
    if (!Array.isArray(list)) {
      return [];
    }
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || typeof r !== "object") continue;
      const ts = toFiniteOrNull(r.minute_ts);
      const laeq = toFiniteOrNull(r.laeq);
      if (ts == null || laeq == null) continue;
      out.push({
        ts: ts,
        minute_ts: ts,
        laeq: laeq,
        lafmax: toFiniteOrNull(r.lafmax) ?? laeq,
        leq_speech: toFiniteOrNull(r.leq_speech),
        sample_count: toFiniteOrNull(r.sample_count) ?? 0
      });
    }
    out.sort(function (a, b) { return a.ts - b.ts; });
    return out;
  }

  function normalizeScorecard(list) {
    if (!Array.isArray(list)) {
      return [];
    }
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const row = list[i];
      if (!row || typeof row !== "object") continue;
      const startTs = toFiniteOrNull(row.start_ts);
      const endTs = toFiniteOrNull(row.end_ts);
      if (startTs == null || endTs == null) continue;
      out.push({
        slot_id: String(row.slot_id || startTs),
        start_ts: startTs,
        end_ts: endTs,
        category: sanitizeCategory(row.category),
        sample_minutes: toFiniteOrNull(row.sample_minutes) ?? 0,
        laeq: toFiniteOrNull(row.laeq),
        lafmax: toFiniteOrNull(row.lafmax),
        leq_speech: toFiniteOrNull(row.leq_speech),
        pause_laeq: toFiniteOrNull(row.pause_laeq),
        pause_speech: toFiniteOrNull(row.pause_speech),
        speech_delta_db: toFiniteOrNull(row.speech_delta_db),
        broadband_delta_db: toFiniteOrNull(row.broadband_delta_db),
        ta_limit_dba: toFiniteOrNull(row.ta_limit_dba) ?? taSpecAt(startTs).limitDba
      });
    }
    out.sort(function (a, b) { return b.start_ts - a.start_ts; });
    return out;
  }

  function buildDemoDataset() {
    const nowSec = Math.floor(Date.now() / 1000);
    const alignedNow = nowSec - (nowSec % 60);
    const baseLaeqL90 = 30.2;
    const baseSpeechL90 = 24.6;

    function seededNoise(seed) {
      const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
      return x - Math.floor(x);
    }

    const slotSpecs = [];
    const nowParts = getBerlinParts(alignedNow);

    const templates = [
      { startH: 9, startM: 0, durMin: 60, cat: "Pilates Session", voiceGain: 7.4, broadbandGain: 3.9 },
      { startH: 10, startM: 30, durMin: 55, cat: "Yoga Session", voiceGain: 4.3, broadbandGain: 2.5 },
      { startH: 17, startM: 30, durMin: 55, cat: "Functional Training", voiceGain: 12.2, broadbandGain: 5.8 },
      { startH: 18, startM: 45, durMin: 60, cat: "Fitness Session", voiceGain: 8.6, broadbandGain: 4.4 }
    ];

    for (let dayOffset = -13; dayOffset <= 1; dayOffset++) {
      for (let t = 0; t < templates.length; t++) {
        const tpl = templates[t];
        const startTs = berlinWallToEpoch(nowParts.year, nowParts.month, nowParts.day + dayOffset, tpl.startH, tpl.startM);
        const endTs = startTs + tpl.durMin * 60;
        const dayVar = (seededNoise(dayOffset * 31 + t * 7) - 0.5) * 2.2;
        slotSpecs.push({
          slot_id: "demo-" + startTs,
          start_ts: startTs,
          end_ts: endTs,
          category: tpl.cat,
          voiceGain: Math.max(2.5, tpl.voiceGain + dayVar),
          broadbandGain: Math.max(1.6, tpl.broadbandGain + dayVar * 0.45)
        });
      }
    }

    const livePrevStart = alignedNow - 85 * 60;
    const livePrevEnd = alignedNow - 30 * 60;
    const liveActiveStart = alignedNow - 18 * 60;
    const liveActiveEnd = alignedNow + 37 * 60;
    const liveNextStart = alignedNow + 65 * 60;
    const liveNextEnd = alignedNow + 120 * 60;

    const filteredSpecs = slotSpecs.filter(function (s) {
      return s.end_ts < livePrevStart - 1800 || s.start_ts > liveNextEnd + 1800;
    });

    filteredSpecs.push(
      {
        slot_id: "demo-recent",
        start_ts: livePrevStart,
        end_ts: livePrevEnd,
        category: "Functional Training",
        voiceGain: 11.8,
        broadbandGain: 5.3
      },
      {
        slot_id: "demo-active",
        start_ts: liveActiveStart,
        end_ts: liveActiveEnd,
        category: "Pilates Session",
        voiceGain: 7.6,
        broadbandGain: 4.1
      },
      {
        slot_id: "demo-upcoming",
        start_ts: liveNextStart,
        end_ts: liveNextEnd,
        category: "Yoga Session",
        voiceGain: 4.2,
        broadbandGain: 2.3
      }
    );

    filteredSpecs.sort(function (a, b) { return a.start_ts - b.start_ts; });

    function findActiveOrBuffer(ts) {
      for (let i = 0; i < filteredSpecs.length; i++) {
        const s = filteredSpecs[i];
        if (ts >= s.start_ts && ts <= s.end_ts) {
          return { mode: "session", slot: s };
        }
      }
      for (let i = 0; i < filteredSpecs.length; i++) {
        const s = filteredSpecs[i];
        if (ts >= s.start_ts - 900 && ts <= s.end_ts + 900) {
          return { mode: "pause", slot: s };
        }
      }
      return null;
    }

    function synthPoint(ts, jitterScale) {
      const ctx = findActiveOrBuffer(ts);
      if (!ctx) return null;
      const n1 = seededNoise(ts * 0.017) - 0.5;
      const n2 = seededNoise(ts * 0.031 + 11) - 0.5;
      const phraseWave = Math.sin(ts / 26) * 0.9 + Math.sin(ts / 7) * 0.6;
      if (ctx.mode === "pause") {
        const laeq = baseLaeqL90 + 0.4 + n1 * 0.9 * jitterScale;
        const speech = baseSpeechL90 + 0.4 + n2 * 0.9 * jitterScale;
        return {
          laeq: Number(laeq.toFixed(1)),
          lafmax: Number((laeq + 2.4 + Math.abs(n2) * 2.5).toFixed(1)),
          leq_speech: Number(speech.toFixed(1))
        };
      }
      const s = ctx.slot;
      const progress = (ts - s.start_ts) / Math.max(1, s.end_ts - s.start_ts);
      const envelope = progress < 0.08 ? 0.55 + progress * 5.5 : (progress > 0.92 ? 0.65 : 1.0);
      const laeq = baseLaeqL90 + s.broadbandGain * envelope + phraseWave * 0.55 + n1 * 1.3 * jitterScale;
      const speech = baseSpeechL90 + s.voiceGain * envelope + phraseWave * 1.05 + n2 * 1.6 * jitterScale;
      const lafmax = laeq + 4.4 + Math.abs(n1) * 4.2 + (phraseWave > 0.8 ? 1.8 : 0);
      return {
        laeq: Number(laeq.toFixed(1)),
        lafmax: Number(lafmax.toFixed(1)),
        leq_speech: Number(speech.toFixed(1))
      };
    }

    const rollups14d = [];
    const start14d = alignedNow - 14 * 86400;
    for (let ts = start14d; ts <= alignedNow; ts += 60) {
      const pt = synthPoint(ts, 0.8);
      if (pt) {
        rollups14d.push({
          ts: ts,
          minute_ts: ts,
          laeq: pt.laeq,
          lafmax: pt.lafmax,
          leq_speech: pt.leq_speech,
          sample_count: 30
        });
      }
    }

    const samples2s = [];
    const start2h = alignedNow - 7200;
    for (let ts = start2h; ts <= alignedNow; ts += 2) {
      const pt = synthPoint(ts, 1.15);
      if (pt) {
        samples2s.push({
          ts: ts,
          laeq: pt.laeq,
          lafmax: pt.lafmax,
          leq_speech: pt.leq_speech
        });
      }
    }

    const scorecard = [];
    for (let i = 0; i < filteredSpecs.length; i++) {
      const s = filteredSpecs[i];
      if (s.start_ts > alignedNow) continue;
      const inSlot = rollups14d.filter(function (r) {
        return r.ts >= s.start_ts && r.ts < Math.min(s.end_ts, alignedNow + 60);
      });
      if (inSlot.length === 0) continue;
      const avgLaeq = energyAverageDb(inSlot.map(function (r) { return r.laeq; }));
      const avgSpeech = energyAverageDb(inSlot.map(function (r) { return r.leq_speech; }));
      let maxPeak = -Infinity;
      for (let k = 0; k < inSlot.length; k++) {
        if (inSlot[k].lafmax > maxPeak) maxPeak = inSlot[k].lafmax;
      }
      scorecard.push({
        slot_id: s.slot_id,
        start_ts: s.start_ts,
        end_ts: s.end_ts,
        category: s.category,
        sample_minutes: inSlot.length,
        laeq: Number(avgLaeq.toFixed(1)),
        lafmax: Number(maxPeak.toFixed(1)),
        leq_speech: Number(avgSpeech.toFixed(1)),
        pause_laeq: baseLaeqL90,
        pause_speech: baseSpeechL90,
        speech_delta_db: Number((avgSpeech - baseSpeechL90).toFixed(1)),
        broadband_delta_db: Number((avgLaeq - baseLaeqL90).toFixed(1)),
        ta_limit_dba: taSpecAt(s.start_ts).limitDba
      });
    }
    scorecard.sort(function (a, b) { return b.start_ts - a.start_ts; });

    const publicSlots = filteredSpecs.map(function (s) {
      return {
        slot_id: s.slot_id,
        start_ts: s.start_ts,
        end_ts: s.end_ts,
        category: s.category
      };
    });

    return {
      server_ts: alignedNow,
      state: {
        active: true,
        runtime_state: "CAPTURING",
        mode: "AUTO",
        updated_ts: alignedNow,
        next_window_start_ts: liveNextStart - 900,
        current_window_end_ts: liveActiveEnd + 900,
        hardware_floor_dba: DEFAULT_HARDWARE_FLOOR_DBA,
        calibrated: false
      },
      baseline: {
        laeq_l90: baseLaeqL90,
        speech_l90: baseSpeechL90,
        pause_minutes_used: 48
      },
      samples2s: samples2s,
      rollups14d: rollups14d,
      slots: publicSlots,
      scorecard: scorecard
    };
  }

  const store = {
    activeRange: "live",
    serverTs: null,
    lastFetchTs: null,
    networkError: false,
    state: null,
    baseline: { laeq_l90: null, speech_l90: null, pause_minutes_used: 0 },
    samples2sMap: new Map(),
    lastSample2sTs: 0,
    rollupsTodayMap: new Map(),
    historyCache: new Map(),
    slotsMap: new Map(),
    scorecardByRange: new Map(),
    lastTodayHistoryFetchMs: 0,
    isZoomed: false,
    demoData: CONFIG.demoMode ? buildDemoDataset() : null
  };

  function mergeSlots(slots) {
    for (let i = 0; i < slots.length; i++) {
      store.slotsMap.set(slots[i].slot_id, slots[i]);
    }
  }

  function applyLivePayload(raw) {
    const serverTs = toFiniteOrNull(raw.server_ts) ?? Math.floor(Date.now() / 1000);
    store.serverTs = serverTs;
    store.lastFetchTs = Math.floor(Date.now() / 1000);
    store.networkError = false;
    store.state = normalizeState(raw.state);
    store.baseline = normalizeBaseline(raw.baseline);

    const samples = normalizeSamples2s(raw.samples_2s);
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      store.samples2sMap.set(s.ts, s);
      if (s.ts > store.lastSample2sTs) {
        store.lastSample2sTs = s.ts;
      }
    }
    const cutoff2s = serverTs - 9000;
    store.samples2sMap.forEach(function (_val, ts) {
      if (ts < cutoff2s) {
        store.samples2sMap.delete(ts);
      }
    });

    const rollups = normalizeRollups1m(raw.rollups_today_1m);
    for (let i = 0; i < rollups.length; i++) {
      store.rollupsTodayMap.set(rollups[i].ts, rollups[i]);
    }
    const cutoff1m = serverTs - 2 * 86400;
    store.rollupsTodayMap.forEach(function (_val, ts) {
      if (ts < cutoff1m) {
        store.rollupsTodayMap.delete(ts);
      }
    });

    mergeSlots(normalizeSlots(raw.course_slots));
  }

  function applyHistoryPayload(days, raw) {
    const serverTs = toFiniteOrNull(raw.server_ts) ?? Math.floor(Date.now() / 1000);
    store.serverTs = serverTs;
    store.lastFetchTs = Math.floor(Date.now() / 1000);
    store.networkError = false;
    if (raw.state !== undefined) {
      store.state = normalizeState(raw.state);
    }
    if (raw.baseline) {
      store.baseline = normalizeBaseline(raw.baseline);
    }
    const rollups = normalizeRollups1m(raw.rollups_1m);
    const slots = normalizeSlots(raw.course_slots);
    const scorecard = normalizeScorecard(raw.course_scorecard);
    mergeSlots(slots);
    store.historyCache.set(days, rollups);
    store.scorecardByRange.set(days, scorecard);
  }

  async function fetchJson(url) {
    const resp = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store"
    });
    if (!resp.ok) {
      throw new Error("HTTP " + resp.status);
    }
    return resp.json();
  }

  async function refreshLiveAndToday(forceFullLive) {
    if (CONFIG.demoMode) {
      renderAll();
      return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const sinceParam = (!forceFullLive && store.lastSample2sTs > 0)
      ? Math.max(0, store.lastSample2sTs - 4)
      : (nowSec - 7500);

    const needHistory1d = !store.scorecardByRange.has(1) || (Date.now() - store.lastTodayHistoryFetchMs > 60000);
    try {
      const livePromise = fetchJson(CONFIG.apiBaseUrl + "/api/v1/live?since=" + sinceParam);
      const histPromise = needHistory1d
        ? fetchJson(CONFIG.apiBaseUrl + "/api/v1/history?days=1")
        : Promise.resolve(null);

      const results = await Promise.all([livePromise, histPromise]);
      applyLivePayload(results[0]);
      if (results[1]) {
        applyHistoryPayload(1, results[1]);
        store.lastTodayHistoryFetchMs = Date.now();
      }
    } catch (_err) {
      store.networkError = true;
    }
    renderAll();
  }

  async function refreshHistoryRange(days) {
    if (CONFIG.demoMode) {
      renderAll();
      return;
    }
    try {
      const payload = await fetchJson(CONFIG.apiBaseUrl + "/api/v1/history?days=" + days);
      applyHistoryPayload(days, payload);
    } catch (_err) {
      store.networkError = true;
    }
    renderAll();
  }

  function getActiveViewData() {
    const spec = RANGE_SPECS[store.activeRange] || RANGE_SPECS.live;
    if (CONFIG.demoMode && store.demoData) {
      const d = store.demoData;
      const endTs = d.server_ts;
      const startTs = endTs - spec.windowSec;
      const points = spec.key === "live"
        ? d.samples2s.filter(function (p) { return p.ts >= startTs && p.ts <= endTs; })
        : d.rollups14d.filter(function (p) { return p.ts >= startTs && p.ts <= endTs; });
      const scorecard = d.scorecard.filter(function (row) {
        return row.end_ts >= endTs - spec.daysParam * 86400;
      });
      return {
        spec: spec,
        refTs: endTs,
        startTs: startTs,
        endTs: endTs,
        state: d.state,
        baseline: d.baseline,
        points: points,
        hasTodayRollups: d.rollups14d.some(function (p) { return p.ts >= endTs - 86400; }),
        slots: d.slots,
        scorecard: scorecard
      };
    }

    const refTs = store.serverTs ?? Math.floor(Date.now() / 1000);
    const endTs = refTs;
    const startTs = endTs - spec.windowSec;

    let points = [];
    if (spec.key === "live") {
      points = Array.from(store.samples2sMap.values()).filter(function (p) {
        return p.ts >= startTs && p.ts <= endTs;
      });
      points.sort(function (a, b) { return a.ts - b.ts; });
    } else if (spec.key === "today") {
      const merged = new Map();
      const hist1 = store.historyCache.get(1) || [];
      for (let i = 0; i < hist1.length; i++) {
        merged.set(hist1[i].ts, hist1[i]);
      }
      store.rollupsTodayMap.forEach(function (val, ts) {
        merged.set(ts, val);
      });
      points = Array.from(merged.values()).filter(function (p) {
        return p.ts >= startTs && p.ts <= endTs;
      });
      points.sort(function (a, b) { return a.ts - b.ts; });
    } else {
      const hist = store.historyCache.get(spec.daysParam) || [];
      points = hist.filter(function (p) {
        return p.ts >= startTs && p.ts <= endTs;
      });
    }

    const slots = Array.from(store.slotsMap.values()).sort(function (a, b) {
      return a.start_ts - b.start_ts;
    });

    const scorecard = (store.scorecardByRange.get(spec.daysParam) || store.scorecardByRange.get(1) || []).slice();

    return {
      spec: spec,
      refTs: refTs,
      startTs: startTs,
      endTs: endTs,
      state: store.state,
      baseline: store.baseline,
      points: points,
      hasTodayRollups: store.rollupsTodayMap.size > 0 || (store.historyCache.get(1) || []).length > 0,
      slots: slots,
      scorecard: scorecard
    };
  }

  function buildAlignedChartSeries(view) {
    const points = view.points;
    const startTs = view.startTs;
    const endTs = view.endTs;
    const maxGapSec = view.spec.maxGapSec;
    const stepSec = view.spec.stepSec;
    const laeqL90 = view.baseline.laeq_l90;
    const speechL90 = view.baseline.speech_l90;

    const pointByTs = new Map();
    const tsSet = new Set([startTs, endTs]);

    const transitions = findTaTransitions(startTs, endTs);
    for (let i = 0; i < transitions.length; i++) {
      const t = transitions[i];
      if (t - 1 > startTs) tsSet.add(t - 1);
      tsSet.add(t);
    }

    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      pointByTs.set(p.ts, p);
      tsSet.add(p.ts);
      if (i > 0 && p.ts - points[i - 1].ts > maxGapSec) {
        const gapTs = points[i - 1].ts + stepSec;
        if (gapTs < p.ts) {
          tsSet.add(gapTs);
        }
      }
    }

    if (points.length > 0) {
      const lastPt = points[points.length - 1];
      if (endTs - lastPt.ts > maxGapSec) {
        const tailGap = lastPt.ts + stepSec;
        if (tailGap < endTs) {
          tsSet.add(tailGap);
        }
      }
    }

    const xs = Array.from(tsSet).sort(function (a, b) { return a - b; });
    const n = xs.length;
    const laeqArr = new Array(n);
    const lafmaxArr = new Array(n);
    const taArr = new Array(n);
    const l90BroadArr = new Array(n);

    const speechArr = new Array(n);
    const l90SpeechArr = new Array(n);
    const plus6Arr = new Array(n);
    const plus10Arr = new Array(n);

    for (let i = 0; i < n; i++) {
      const ts = xs[i];
      const pt = pointByTs.get(ts);
      laeqArr[i] = pt ? pt.laeq : null;
      lafmaxArr[i] = pt ? pt.lafmax : null;
      taArr[i] = taSpecAt(ts).limitDba;
      l90BroadArr[i] = laeqL90;

      speechArr[i] = pt ? pt.leq_speech : null;
      l90SpeechArr[i] = speechL90;
      plus6Arr[i] = speechL90 != null ? Number((speechL90 + VOICE_NOTICEABLE_DB).toFixed(2)) : null;
      plus10Arr[i] = speechL90 != null ? Number((speechL90 + VOICE_ACTION_DB).toFixed(2)) : null;
    }

    return {
      broadbandData: [xs, laeqArr, lafmaxArr, taArr, l90BroadArr],
      voiceData: [xs, speechArr, l90SpeechArr, plus6Arr, plus10Arr],
      sampleCount: points.length
    };
  }

  function describeStatus(view) {
    if (store.networkError && !CONFIG.demoMode) {
      return {
        tone: "tone-warn",
        primary: "Backend Unreachable",
        detail: "Retrying every " + Math.round(CONFIG.livePollMs / 1000) + "s"
      };
    }

    const st = view.state;
    if (!st) {
      return {
        tone: "tone-idle",
        primary: "Waiting for Sensor Heartbeat",
        detail: ""
      };
    }

    const code = st.runtime_state.toUpperCase();
    if (code === "RECOVERING_USB") {
      return {
        tone: "tone-warn",
        primary: "Sensor Reconnecting",
        detail: "USB audio recovery active"
      };
    }

    if (code === "PAUSED_LOCAL" || code === "PAUSED_CALL" || code === "STOPPED_MANUAL") {
      return {
        tone: "tone-paused",
        primary: "Measurement Paused",
        detail: ""
      };
    }

    if (st.active || code === "CAPTURING") {
      let activeSlot = null;
      for (let i = 0; i < view.slots.length; i++) {
        const s = view.slots[i];
        if (view.refTs >= s.start_ts && view.refTs <= s.end_ts) {
          activeSlot = s;
          break;
        }
      }
      return {
        tone: "tone-live",
        primary: "Live Window Active",
        detail: activeSlot ? activeSlot.category : "Pre/Post Session Baseline Buffer"
      };
    }

    let nextDetail = "";
    const nextTs = st.next_window_start_ts ?? findNextWindowTs(view.slots, view.refTs);
    if (nextTs != null) {
      const sameDay = dtfDateFull.format(new Date(nextTs * 1000)) === dtfDateFull.format(new Date(view.refTs * 1000));
      nextDetail = "Next window: " + (sameDay ? formatHM(nextTs) : formatWindowStartWithDay(nextTs));
    }

    return {
      tone: "tone-idle",
      primary: "Idle Between Scheduled Sessions",
      detail: nextDetail
    };
  }

  function formatWindowStartWithDay(tsSec) {
    const d = new Date(tsSec * 1000);
    return dtfDateShort.format(d) + " " + dtfTimeHM.format(d);
  }

  function findNextWindowTs(slots, refTs) {
    for (let i = 0; i < slots.length; i++) {
      const bufferedStart = slots[i].start_ts - 900;
      if (bufferedStart > refTs) {
        return bufferedStart;
      }
      if (slots[i].start_ts > refTs) {
        return slots[i].start_ts;
      }
    }
    return null;
  }

  function deriveLatestReading(view) {
    if (view.points.length > 0) {
      return view.points[view.points.length - 1];
    }
    if (!CONFIG.demoMode && store.samples2sMap.size > 0) {
      const all2s = Array.from(store.samples2sMap.values()).sort(function (a, b) { return a.ts - b.ts; });
      return all2s[all2s.length - 1];
    }
    if (!CONFIG.demoMode && store.rollupsTodayMap.size > 0) {
      const all1m = Array.from(store.rollupsTodayMap.values()).sort(function (a, b) { return a.ts - b.ts; });
      return all1m[all1m.length - 1];
    }
    return null;
  }

  function deriveSessionSummary(view) {
    let liveSlot = null;
    for (let i = 0; i < view.slots.length; i++) {
      const s = view.slots[i];
      if (view.refTs >= s.start_ts && view.refTs <= s.end_ts) {
        liveSlot = s;
        break;
      }
    }

    if (liveSlot) {
      for (let i = 0; i < view.scorecard.length; i++) {
        if (view.scorecard[i].slot_id === liveSlot.slot_id) {
          return { isLive: true, item: view.scorecard[i] };
        }
      }
      const inSlotPts = view.points.filter(function (p) {
        return p.ts >= liveSlot.start_ts && p.ts <= liveSlot.end_ts;
      });
      const avgLaeq = energyAverageDb(inSlotPts.map(function (p) { return p.laeq; }));
      const avgSpeech = energyAverageDb(inSlotPts.map(function (p) { return p.leq_speech; }));
      const speechL90 = view.baseline.speech_l90;
      return {
        isLive: true,
        item: {
          slot_id: liveSlot.slot_id,
          start_ts: liveSlot.start_ts,
          end_ts: liveSlot.end_ts,
          category: liveSlot.category,
          laeq: avgLaeq,
          speech_delta_db: (avgSpeech != null && speechL90 != null) ? (avgSpeech - speechL90) : null
        }
      };
    }

    if (view.scorecard.length > 0) {
      return { isLive: false, item: view.scorecard[0] };
    }
    return null;
  }

  const dom = {
    demoBadge: document.getElementById("demo-badge"),
    tzLabel: document.getElementById("tz-label"),
    statusPill: document.getElementById("status-pill"),
    statusPrimary: document.getElementById("status-primary"),
    statusDetail: document.getElementById("status-detail"),
    syncMeta: document.getElementById("sync-meta"),
    rangeTabs: Array.from(document.querySelectorAll(".range-tab")),

    cardBroadbandStamp: document.getElementById("card-broadband-stamp"),
    cardLaeqVal: document.getElementById("card-laeq-val"),
    cardTaBadge: document.getElementById("card-ta-badge"),
    cardTaPeriod: document.getElementById("card-ta-period"),
    cardTaLimit: document.getElementById("card-ta-limit"),
    cardLafmaxVal: document.getElementById("card-lafmax-val"),

    cardVoicePill: document.getElementById("card-voice-pill"),
    cardVoiceDelta: document.getElementById("card-voice-delta"),
    cardVoiceAbs: document.getElementById("card-voice-abs"),

    cardBaselineWindow: document.getElementById("card-baseline-window"),
    cardL90Broadband: document.getElementById("card-l90-broadband"),
    cardL90Speech: document.getElementById("card-l90-speech"),
    cardFloorNote: document.getElementById("card-floor-note"),

    cardSessionHeading: document.getElementById("card-session-heading"),
    cardSessionPill: document.getElementById("card-session-pill"),
    cardSessionCat: document.getElementById("card-session-cat"),
    cardSessionTime: document.getElementById("card-session-time"),
    cardSessionMetrics: document.getElementById("card-session-metrics"),

    resetZoomBtn: document.getElementById("reset-zoom-btn"),
    cursorBroadbandTime: document.getElementById("cursor-broadband-time"),
    valBroadbandLaeq: document.getElementById("val-broadband-laeq"),
    valBroadbandLafmax: document.getElementById("val-broadband-lafmax"),
    valBroadbandTa: document.getElementById("val-broadband-ta"),
    valBroadbandL90: document.getElementById("val-broadband-l90"),

    cursorVoiceTime: document.getElementById("cursor-voice-time"),
    valVoiceLeq: document.getElementById("val-voice-leq"),
    valVoiceDelta: document.getElementById("val-voice-delta"),
    valVoiceL90: document.getElementById("val-voice-l90"),
    valVoiceP6: document.getElementById("val-voice-p6"),
    valVoiceP10: document.getElementById("val-voice-p10"),

    chartBroadbandStage: document.getElementById("chart-broadband-stage"),
    chartBroadbandMount: document.getElementById("chart-broadband"),
    emptyBroadband: document.getElementById("empty-broadband"),
    emptyBroadbandMsg: document.getElementById("empty-broadband-msg"),
    emptyBroadbandSub: document.getElementById("empty-broadband-sub"),
    emptySwitchToday: document.getElementById("empty-switch-today"),

    chartVoiceStage: document.getElementById("chart-voice-stage"),
    chartVoiceMount: document.getElementById("chart-voice"),
    emptyVoice: document.getElementById("empty-voice"),

    scorecardCount: document.getElementById("scorecard-count"),
    scorecardTbody: document.getElementById("scorecard-tbody"),
    upcomingList: document.getElementById("upcoming-list")
  };

  function setPill(el, tone, text) {
    el.className = "guidance-pill " + tone;
    el.textContent = text;
  }

  function renderHeaderAndCards(view) {
    dom.demoBadge.hidden = !CONFIG.demoMode;
    dom.tzLabel.textContent = CONFIG.timezone;

    const stInfo = describeStatus(view);
    dom.statusPill.className = "status-pill " + stInfo.tone;
    dom.statusPrimary.textContent = stInfo.primary;
    dom.statusDetail.textContent = stInfo.detail;

    if (CONFIG.demoMode) {
      dom.syncMeta.textContent = "Synthetic preview · " + formatHMS(view.refTs) + " " + getZoneAbbrev(view.refTs);
    } else if (store.networkError) {
      dom.syncMeta.textContent = "Offline · target " + CONFIG.apiBaseUrl;
    } else if (store.lastFetchTs) {
      const pollNote = view.spec.autoPoll ? " · " + Math.round(CONFIG.livePollMs / 1000) + "s poll" : "";
      dom.syncMeta.textContent = "Updated " + formatHMS(store.lastFetchTs) + " " + getZoneAbbrev(store.lastFetchTs) + pollNote;
    } else {
      dom.syncMeta.textContent = "Connecting…";
    }

    const latest = deriveLatestReading(view);
    const refForTa = latest ? latest.ts : view.refTs;
    const ta = taSpecAt(refForTa);

    dom.cardTaPeriod.textContent = ta.periodLabel;
    dom.cardTaLimit.textContent = ta.limitDba.toFixed(1) + " dB(A)";

    if (latest) {
      const isRecentLive = view.state && view.state.active && (view.refTs - latest.ts <= 30);
      dom.cardBroadbandStamp.textContent = (isRecentLive ? "Live · " : "At ") + formatHMS(latest.ts);
      dom.cardLaeqVal.textContent = formatDb(latest.laeq);
      dom.cardLafmaxVal.textContent = formatDb(latest.lafmax) + " dB(A) (ref " + ta.peakLimitDba.toFixed(0) + ")";

      const margin = latest.laeq - ta.limitDba;
      if (margin <= 0) {
        setPill(dom.cardTaBadge, "tone-good", formatSignedDb(margin) + " dB vs. limit");
      } else {
        setPill(dom.cardTaBadge, "tone-action", formatSignedDb(margin) + " dB over limit");
      }
    } else {
      dom.cardBroadbandStamp.textContent = "No samples yet";
      dom.cardLaeqVal.textContent = "—";
      dom.cardLafmaxVal.textContent = "— (ref " + ta.peakLimitDba.toFixed(0) + " dB(A))";
      setPill(dom.cardTaBadge, "tone-neutral", "TA Lärm " + ta.limitDba.toFixed(0) + " dB(A)");
    }

    const speechL90 = view.baseline.speech_l90;
    if (latest && latest.leq_speech != null && speechL90 != null) {
      const delta = latest.leq_speech - speechL90;
      const cls = classifyVoiceDelta(delta);
      dom.cardVoiceDelta.textContent = formatSignedDb(delta);
      dom.cardVoiceAbs.textContent = formatDb(latest.leq_speech) + " dB";
      setPill(dom.cardVoicePill, cls.tone, cls.label);
    } else if (latest && latest.leq_speech != null) {
      dom.cardVoiceDelta.textContent = "—";
      dom.cardVoiceAbs.textContent = formatDb(latest.leq_speech) + " dB";
      setPill(dom.cardVoicePill, "tone-neutral", "Calibrating pause L90");
    } else {
      dom.cardVoiceDelta.textContent = "—";
      dom.cardVoiceAbs.textContent = "—";
      setPill(dom.cardVoicePill, "tone-neutral", "Awaiting samples");
    }

    const laeqL90 = view.baseline.laeq_l90;
    const hwFloor = view.state ? view.state.hardware_floor_dba : DEFAULT_HARDWARE_FLOOR_DBA;
    dom.cardL90Broadband.textContent = formatDb(laeqL90);
    dom.cardL90Speech.textContent = speechL90 != null ? formatDb(speechL90) + " dB" : "—";
    dom.cardBaselineWindow.textContent = view.baseline.pause_minutes_used > 0
      ? view.baseline.pause_minutes_used + " pause min"
      : "Inter-session pauses";

    if (laeqL90 != null && laeqL90 <= hwFloor + 2.0) {
      dom.cardFloorNote.textContent = "Near ~" + hwFloor.toFixed(1) + " dB(A) capsule floor";
    } else {
      dom.cardFloorNote.textContent = "Capsule floor ~" + hwFloor.toFixed(1) + " dB(A)";
    }

    const sessionSummary = deriveSessionSummary(view);
    if (sessionSummary) {
      const item = sessionSummary.item;
      dom.cardSessionHeading.textContent = sessionSummary.isLive ? "Active Session Now" : "Latest Measured Session";
      dom.cardSessionCat.textContent = item.category;
      dom.cardSessionTime.textContent = formatWindowRange(item.start_ts, item.end_ts, true);
      const avgPart = item.laeq != null ? formatDb(item.laeq) + " dB(A)" : "Collecting…";
      const deltaPart = item.speech_delta_db != null ? formatSignedDb(item.speech_delta_db) + " dB" : "—";
      dom.cardSessionMetrics.textContent = avgPart + " · " + deltaPart;
      const cls = classifyVoiceDelta(item.speech_delta_db);
      setPill(
        dom.cardSessionPill,
        item.speech_delta_db != null ? cls.tone : "tone-neutral",
        item.speech_delta_db != null ? cls.shortLabel : (sessionSummary.isLive ? "In progress" : "Recorded")
      );
    } else {
      dom.cardSessionHeading.textContent = "Current / Latest Session";
      dom.cardSessionCat.textContent = "No measured session yet";
      dom.cardSessionTime.textContent = "—";
      dom.cardSessionMetrics.textContent = "—";
      setPill(dom.cardSessionPill, "tone-neutral", "Waiting");
    }
  }

  function renderScorecardAndUpcoming(view) {
    const rows = view.scorecard;
    dom.scorecardCount.textContent = rows.length + (rows.length === 1 ? " session" : " sessions");

    dom.scorecardTbody.textContent = "";
    if (rows.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 8;
      td.className = "table-empty-cell";
      td.textContent = store.networkError && !CONFIG.demoMode
        ? "Backend unreachable — session scorecard will populate once connected."
        : "No measured sessions recorded in this period yet.";
      tr.appendChild(td);
      dom.scorecardTbody.appendChild(tr);
    } else {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const tr = document.createElement("tr");
        const slotMin = Math.max(1, Math.round((r.end_ts - r.start_ts) / 60));
        const durText = r.sample_minutes > 0 ? (r.sample_minutes + " / " + slotMin + " min") : (slotMin + " min");
        const cls = classifyVoiceDelta(r.speech_delta_db);

        appendCell(tr, dtfDateFull.format(new Date(r.start_ts * 1000)));
        appendCell(tr, formatWindowRange(r.start_ts, r.end_ts, false));
        appendCell(tr, r.category, "cat-cell");
        appendCell(tr, durText, "num-col");
        appendCell(tr, r.laeq != null ? formatDb(r.laeq) + " dB(A)" : "—", "num-col");
        appendCell(tr, r.lafmax != null ? formatDb(r.lafmax) + " dB(A)" : "—", "num-col");
        appendCell(tr, r.speech_delta_db != null ? formatSignedDb(r.speech_delta_db) + " dB" : "—", "num-col");

        const statusTd = document.createElement("td");
        const pill = document.createElement("span");
        pill.className = "guidance-pill " + cls.tone;
        pill.textContent = r.speech_delta_db != null ? cls.label : "Insufficient samples";
        statusTd.appendChild(pill);
        tr.appendChild(statusTd);

        dom.scorecardTbody.appendChild(tr);
      }
    }

    const upcoming = view.slots.filter(function (s) {
      return s.end_ts >= view.refTs;
    }).slice(0, 7);

    dom.upcomingList.textContent = "";
    if (upcoming.length === 0) {
      const li = document.createElement("li");
      li.className = "upcoming-empty";
      li.textContent = "No upcoming scheduled windows in current sync.";
      dom.upcomingList.appendChild(li);
    } else {
      for (let i = 0; i < upcoming.length; i++) {
        const s = upcoming[i];
        const isLive = view.refTs >= s.start_ts && view.refTs <= s.end_ts;
        const inPreBuffer = !isLive && view.refTs >= s.start_ts - 900 && view.refTs < s.start_ts;

        const li = document.createElement("li");
        li.className = "upcoming-item" + (isLive || inPreBuffer ? " is-live" : "");

        const left = document.createElement("div");
        const catDiv = document.createElement("div");
        catDiv.className = "upcoming-cat";
        catDiv.textContent = s.category;

        const whenDiv = document.createElement("div");
        whenDiv.className = "upcoming-when";
        whenDiv.textContent = formatWindowRange(s.start_ts, s.end_ts, true);

        left.appendChild(catDiv);
        left.appendChild(whenDiv);

        const tag = document.createElement("span");
        tag.className = "upcoming-tag";
        tag.textContent = isLive ? "Active now" : (inPreBuffer ? "Pre-session buffer" : "±15m buffer");

        li.appendChild(left);
        li.appendChild(tag);
        dom.upcomingList.appendChild(li);
      }
    }
  }

  function appendCell(tr, text, className) {
    const td = document.createElement("td");
    if (className) td.className = className;
    td.textContent = text;
    tr.appendChild(td);
  }

  const cursorSync = uPlot.sync("mk-noise");
  let chartBroadband = null;
  let chartVoice = null;
  let currentViewForCharts = null;

  function drawCourseSlotsBackdrop(u, drawLabels) {
    const view = currentViewForCharts;
    if (!view || !view.slots || view.slots.length === 0) return;

    const ctx = u.ctx;
    const bbox = u.bbox;
    const xMin = u.scales.x.min;
    const xMax = u.scales.x.max;
    const dpr = window.devicePixelRatio || 1;

    ctx.save();
    ctx.beginPath();
    ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
    ctx.clip();

    for (let i = 0; i < view.slots.length; i++) {
      const slot = view.slots[i];
      if (slot.end_ts < xMin || slot.start_ts > xMax) continue;

      const x0 = Math.max(bbox.left, u.valToPos(slot.start_ts, "x", true));
      const x1 = Math.min(bbox.left + bbox.width, u.valToPos(slot.end_ts, "x", true));
      const w = x1 - x0;
      if (w < 1) continue;

      ctx.fillStyle = "rgba(37, 99, 235, 0.065)";
      ctx.fillRect(x0, bbox.top, w, bbox.height);

      ctx.strokeStyle = "rgba(37, 99, 235, 0.24)";
      ctx.lineWidth = Math.max(1, Math.round(dpr));
      if (slot.start_ts >= xMin) {
        ctx.beginPath();
        ctx.moveTo(x0, bbox.top);
        ctx.lineTo(x0, bbox.top + bbox.height);
        ctx.stroke();
      }
      if (slot.end_ts <= xMax) {
        ctx.beginPath();
        ctx.moveTo(x1, bbox.top);
        ctx.lineTo(x1, bbox.top + bbox.height);
        ctx.stroke();
      }

      if (drawLabels && w >= 46 * dpr) {
        const fontPx = Math.round(11 * dpr);
        ctx.font = "600 " + fontPx + "px ui-sans-serif, system-ui, sans-serif";
        const fullText = slot.category;
        const shortText = slot.category.replace(" Session", "").replace(" Training", "");
        const chosen = w >= 108 * dpr ? fullText : shortText;

        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 + 3 * dpr, bbox.top + 2 * dpr, Math.max(0, w - 6 * dpr), 18 * dpr);
        ctx.clip();

        ctx.fillStyle = "rgba(29, 78, 216, 0.88)";
        ctx.textBaseline = "top";
        ctx.fillText(chosen, x0 + 5 * dpr, bbox.top + 5 * dpr);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  function fillExceedanceAboveThreshold(u, xs, values, thresholds, maxGapSec, fillStyle) {
    if (!xs || !values || !thresholds || xs.length === 0) return;
    const ctx = u.ctx;
    const bbox = u.bbox;
    const dpr = window.devicePixelRatio || 1;

    ctx.save();
    ctx.beginPath();
    ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
    ctx.clip();
    ctx.fillStyle = fillStyle;

    for (let i = 0; i < xs.length - 1; i++) {
      const v0 = values[i];
      const v1 = values[i + 1];
      const lim0 = thresholds[i];
      const lim1 = thresholds[i + 1];

      if (v0 == null || lim0 == null) continue;

      const connected = v1 != null && lim1 != null && (xs[i + 1] - xs[i] <= maxGapSec);
      if (!connected) {
        if (v0 > lim0) {
          const x0 = u.valToPos(xs[i], "x", true);
          const yVal = u.valToPos(v0, "y", true);
          const yLim = u.valToPos(lim0, "y", true);
          ctx.fillRect(x0 - dpr, yVal, 2 * dpr, Math.max(1, yLim - yVal));
        }
        continue;
      }

      const d0 = v0 - lim0;
      const d1 = v1 - lim1;
      if (d0 <= 0 && d1 <= 0) continue;

      const x0 = u.valToPos(xs[i], "x", true);
      const x1 = u.valToPos(xs[i + 1], "x", true);
      const yV0 = u.valToPos(v0, "y", true);
      const yV1 = u.valToPos(v1, "y", true);
      const yL0 = u.valToPos(lim0, "y", true);
      const yL1 = u.valToPos(lim1, "y", true);

      ctx.beginPath();
      if (d0 >= 0 && d1 >= 0) {
        ctx.moveTo(x0, yV0);
        ctx.lineTo(x1, yV1);
        ctx.lineTo(x1, yL1);
        ctx.lineTo(x0, yL0);
      } else if (d0 >= 0 && d1 < 0) {
        const frac = d0 / (d0 - d1);
        const xCross = x0 + (x1 - x0) * frac;
        const yCross = yL0 + (yL1 - yL0) * frac;
        ctx.moveTo(x0, yV0);
        ctx.lineTo(xCross, yCross);
        ctx.lineTo(x0, yL0);
      } else {
        const frac = -d0 / (d1 - d0);
        const xCross = x0 + (x1 - x0) * frac;
        const yCross = yL0 + (yL1 - yL0) * frac;
        ctx.moveTo(xCross, yCross);
        ctx.lineTo(x1, yV1);
        ctx.lineTo(x1, yL1);
      }
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }

  function formatXAxisSplits(u, splits) {
    const span = (u.scales.x.max || 0) - (u.scales.x.min || 0);
    const multiDay = span > 36 * 3600;
    const out = new Array(splits.length);
    let prevDate = "";
    for (let i = 0; i < splits.length; i++) {
      const ts = splits[i];
      const d = new Date(ts * 1000);
      const dateStr = dtfDateShort.format(d);
      const timeStr = dtfTimeHM.format(d);
      if (multiDay) {
        const p = getBerlinParts(ts);
        out[i] = (p.hour === 0 && p.minute === 0) || dateStr !== prevDate
          ? dateStr + " " + timeStr
          : timeStr;
      } else {
        out[i] = dateStr !== prevDate && i > 0 ? dateStr + " " + timeStr : timeStr;
      }
      prevDate = dateStr;
    }
    return out;
  }

  function updateLegendReadouts(idx) {
    const view = currentViewForCharts;
    if (!view || !chartBroadband || !chartVoice) return;

    const bData = chartBroadband.data;
    const vData = chartVoice.data;
    const xs = bData[0];
    if (!xs || xs.length === 0) return;

    let targetIdx = idx;
    if (targetIdx == null || targetIdx < 0 || targetIdx >= xs.length) {
      targetIdx = -1;
      for (let i = xs.length - 1; i >= 0; i--) {
        if (bData[1][i] != null || vData[1][i] != null) {
          targetIdx = i;
          break;
        }
      }
    }

    if (targetIdx < 0) {
      dom.cursorBroadbandTime.textContent = "No samples in current view";
      dom.valBroadbandLaeq.textContent = "—";
      dom.valBroadbandLafmax.textContent = "—";
      dom.valBroadbandTa.textContent = "—";
      dom.valBroadbandL90.textContent = view.baseline.laeq_l90 != null ? formatDb(view.baseline.laeq_l90) + " dB(A)" : "—";

      dom.cursorVoiceTime.textContent = "Synchronized cursor";
      dom.valVoiceLeq.textContent = "—";
      dom.valVoiceDelta.textContent = "—";
      dom.valVoiceL90.textContent = view.baseline.speech_l90 != null ? formatDb(view.baseline.speech_l90) + " dB" : "—";
      dom.valVoiceP6.textContent = view.baseline.speech_l90 != null ? formatDb(view.baseline.speech_l90 + 6) + " dB" : "—";
      dom.valVoiceP10.textContent = view.baseline.speech_l90 != null ? formatDb(view.baseline.speech_l90 + 10) + " dB" : "—";
      return;
    }

    const ts = xs[targetIdx];
    const includeSec = view.spec.key === "live";
    const stamp = (idx == null ? "Latest · " : "") + formatCursorTime(ts, includeSec);

    dom.cursorBroadbandTime.textContent = stamp;
    dom.valBroadbandLaeq.textContent = bData[1][targetIdx] != null ? formatDb(bData[1][targetIdx]) + " dB(A)" : "Idle";
    dom.valBroadbandLafmax.textContent = bData[2][targetIdx] != null ? formatDb(bData[2][targetIdx]) + " dB(A)" : "—";
    dom.valBroadbandTa.textContent = bData[3][targetIdx] != null ? formatDb(bData[3][targetIdx]) + " dB(A)" : "—";
    dom.valBroadbandL90.textContent = bData[4][targetIdx] != null ? formatDb(bData[4][targetIdx]) + " dB(A)" : "—";

    const vLeq = vData[1][targetIdx];
    const vL90 = vData[2][targetIdx];
    dom.cursorVoiceTime.textContent = stamp;
    dom.valVoiceLeq.textContent = vLeq != null ? formatDb(vLeq) + " dB" : "Idle";
    dom.valVoiceDelta.textContent = (vLeq != null && vL90 != null)
      ? formatSignedDb(vLeq - vL90) + " dB"
      : "—";
    dom.valVoiceL90.textContent = vL90 != null ? formatDb(vL90) + " dB" : "—";
    dom.valVoiceP6.textContent = vData[3][targetIdx] != null ? formatDb(vData[3][targetIdx]) + " dB" : "—";
    dom.valVoiceP10.textContent = vData[4][targetIdx] != null ? formatDb(vData[4][targetIdx]) + " dB" : "—";
  }

  function computeYRange(seriesArrays, defaultMin, defaultMax) {
    let minV = Infinity;
    let maxV = -Infinity;
    for (let s = 0; s < seriesArrays.length; s++) {
      const arr = seriesArrays[s];
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v != null && Number.isFinite(v)) {
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
    }
    if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
      return [defaultMin, defaultMax];
    }
    return [
      Math.floor(Math.min(minV - 2.5, defaultMin)),
      Math.ceil(Math.max(maxV + 3.0, defaultMax))
    ];
  }

  function createChartsIfNeeded(aligned) {
    const widthA = Math.max(300, dom.chartBroadbandStage.clientWidth);
    const widthB = Math.max(300, dom.chartVoiceStage.clientWidth);
    const steppedPath = uPlot.paths && uPlot.paths.stepped
      ? uPlot.paths.stepped({ align: 1 })
      : undefined;

    if (!chartBroadband) {
      const optsA = {
        width: widthA,
        height: 268,
        tzDate: function (ts) {
          return uPlot.tzDate(new Date(ts * 1000), CONFIG.timezone);
        },
        legend: { show: false },
        padding: [12, 14, 0, 4],
        cursor: {
          sync: { key: cursorSync.key, setSeries: false },
          drag: { x: true, y: false, setScale: true }
        },
        scales: {
          x: { time: true },
          y: {
            range: function (_u, _dMin, _dMax) {
              const d = chartBroadband ? chartBroadband.data : aligned.broadbandData;
              return computeYRange([d[1], d[2], d[3], d[4]], 23, 47);
            }
          }
        },
        axes: [
          {
            stroke: "#475569",
            grid: { stroke: "#e2e8f0", width: 1 },
            ticks: { stroke: "#cbd5e1", width: 1, size: 5 },
            font: "11px ui-sans-serif, system-ui, sans-serif",
            values: formatXAxisSplits
          },
          {
            stroke: "#475569",
            grid: { stroke: "#e2e8f0", width: 1 },
            ticks: { stroke: "#cbd5e1", width: 1, size: 4 },
            size: 52,
            font: "11px ui-monospace, SFMono-Regular, Menlo, monospace",
            values: function (_u, splits) {
              return splits.map(function (v) { return v.toFixed(0) + " dB"; });
            }
          }
        ],
        series: [
          {},
          {
            label: "LAeq",
            stroke: "#1d4ed8",
            width: 2,
            spanGaps: false
          },
          {
            label: "LAFmax",
            stroke: "rgba(124, 58, 237, 0.62)",
            width: 1.25,
            spanGaps: false
          },
          {
            label: "TA Lärm Limit",
            stroke: "#dc2626",
            width: 1.6,
            dash: [6, 4],
            paths: steppedPath,
            spanGaps: true,
            points: { show: false }
          },
          {
            label: "Quiet Pause L90",
            stroke: "#64748b",
            width: 1.4,
            dash: [2, 4],
            spanGaps: true,
            points: { show: false }
          }
        ],
        hooks: {
          drawClear: [
            function (u) {
              drawCourseSlotsBackdrop(u, true);
            }
          ],
          drawAxes: [
            function (u) {
              const maxGap = currentViewForCharts ? currentViewForCharts.spec.maxGapSec : 180;
              fillExceedanceAboveThreshold(u, u.data[0], u.data[1], u.data[3], maxGap, "rgba(220, 38, 38, 0.19)");
            }
          ],
          setCursor: [
            function (u) {
              updateLegendReadouts(u.cursor.idx);
            }
          ],
          setScale: [
            function (u, key) {
              if (key !== "x" || !currentViewForCharts) return;
              const min = u.scales.x.min;
              const max = u.scales.x.max;
              const fullSpan = currentViewForCharts.endTs - currentViewForCharts.startTs;
              store.isZoomed = (max - min) < fullSpan * 0.96;
              dom.resetZoomBtn.hidden = !store.isZoomed;
              if (chartVoice && (chartVoice.scales.x.min !== min || chartVoice.scales.x.max !== max)) {
                chartVoice.setScale("x", { min: min, max: max });
              }
            }
          ]
        }
      };
      chartBroadband = new uPlot(optsA, aligned.broadbandData, dom.chartBroadbandMount);
    }

    if (!chartVoice) {
      const optsB = {
        width: widthB,
        height: 256,
        tzDate: function (ts) {
          return uPlot.tzDate(new Date(ts * 1000), CONFIG.timezone);
        },
        legend: { show: false },
        padding: [12, 14, 0, 4],
        cursor: {
          sync: { key: cursorSync.key, setSeries: false },
          drag: { x: true, y: false, setScale: true }
        },
        scales: {
          x: { time: true },
          y: {
            range: function () {
              const d = chartVoice ? chartVoice.data : aligned.voiceData;
              return computeYRange([d[1], d[2], d[3], d[4]], 20, 42);
            }
          }
        },
        axes: [
          {
            stroke: "#475569",
            grid: { stroke: "#e2e8f0", width: 1 },
            ticks: { stroke: "#cbd5e1", width: 1, size: 5 },
            font: "11px ui-sans-serif, system-ui, sans-serif",
            values: formatXAxisSplits
          },
          {
            stroke: "#475569",
            grid: { stroke: "#e2e8f0", width: 1 },
            ticks: { stroke: "#cbd5e1", width: 1, size: 4 },
            size: 52,
            font: "11px ui-monospace, SFMono-Regular, Menlo, monospace",
            values: function (_u, splits) {
              return splits.map(function (v) { return v.toFixed(0) + " dB"; });
            }
          }
        ],
        series: [
          {},
          {
            label: "200-1000 Hz Leq",
            stroke: "#0f766e",
            width: 2,
            spanGaps: false
          },
          {
            label: "Quiet Pause L90",
            stroke: "#64748b",
            width: 1.4,
            dash: [2, 4],
            spanGaps: true,
            points: { show: false }
          },
          {
            label: "+6 dB Noticeable",
            stroke: "#d97706",
            width: 1.5,
            dash: [6, 4],
            spanGaps: true,
            points: { show: false }
          },
          {
            label: "+10 dB Adjust",
            stroke: "#dc2626",
            width: 1.6,
            dash: [6, 4],
            spanGaps: true,
            points: { show: false }
          }
        ],
        hooks: {
          drawClear: [
            function (u) {
              drawCourseSlotsBackdrop(u, true);
            }
          ],
          drawAxes: [
            function (u) {
              const maxGap = currentViewForCharts ? currentViewForCharts.spec.maxGapSec : 180;
              fillExceedanceAboveThreshold(u, u.data[0], u.data[1], u.data[3], maxGap, "rgba(245, 158, 11, 0.17)");
              fillExceedanceAboveThreshold(u, u.data[0], u.data[1], u.data[4], maxGap, "rgba(220, 38, 38, 0.22)");
            }
          ],
          setScale: [
            function (u, key) {
              if (key !== "x" || !currentViewForCharts) return;
              const min = u.scales.x.min;
              const max = u.scales.x.max;
              if (chartBroadband && (chartBroadband.scales.x.min !== min || chartBroadband.scales.x.max !== max)) {
                chartBroadband.setScale("x", { min: min, max: max });
              }
            }
          ]
        }
      };
      chartVoice = new uPlot(optsB, aligned.voiceData, dom.chartVoiceMount);
    }
  }

  function renderCharts(view) {
    currentViewForCharts = view;
    const aligned = buildAlignedChartSeries(view);
    createChartsIfNeeded(aligned);

    const preserveZoom = store.isZoomed;
    const prevMin = preserveZoom ? chartBroadband.scales.x.min : view.startTs;
    const prevMax = preserveZoom ? chartBroadband.scales.x.max : view.endTs;

    chartBroadband.setData(aligned.broadbandData, !preserveZoom);
    chartVoice.setData(aligned.voiceData, !preserveZoom);

    if (!preserveZoom) {
      chartBroadband.setScale("x", { min: view.startTs, max: view.endTs });
      chartVoice.setScale("x", { min: view.startTs, max: view.endTs });
    } else {
      chartBroadband.setScale("x", { min: prevMin, max: prevMax });
      chartVoice.setScale("x", { min: prevMin, max: prevMax });
    }

    const empty = aligned.sampleCount === 0;
    dom.emptyBroadband.hidden = !empty;
    dom.emptyVoice.hidden = !empty;

    if (empty) {
      if (store.networkError && !CONFIG.demoMode) {
        dom.emptyBroadbandMsg.textContent = "Backend unreachable (" + CONFIG.apiBaseUrl + ")";
        dom.emptyBroadbandSub.textContent = "The monitor retries automatically every " + Math.round(CONFIG.livePollMs / 1000) + " seconds.";
        dom.emptySwitchToday.hidden = true;
      } else if (view.spec.key === "live" && view.hasTodayRollups) {
        dom.emptyBroadbandMsg.textContent = "No active measurement window in the last 2 hours";
        dom.emptyBroadbandSub.textContent = "Earlier sessions were recorded today. Switch to Today (24h) to inspect full daily trends.";
        dom.emptySwitchToday.hidden = false;
      } else {
        const nextTs = (view.state && view.state.next_window_start_ts) || findNextWindowTs(view.slots, view.refTs);
        dom.emptyBroadbandMsg.textContent = "Waiting for scheduled measurement window";
        dom.emptyBroadbandSub.textContent = nextTs
          ? "Next scheduled capture starts " + formatWindowStartWithDay(nextTs) + " (" + CONFIG.timezone + ")."
          : "Readings appear automatically during scheduled session windows and ±15 min baseline buffers.";
        dom.emptySwitchToday.hidden = true;
      }
    }

    updateLegendReadouts(null);
  }

  function renderAll() {
    const view = getActiveViewData();
    renderHeaderAndCards(view);
    renderCharts(view);
    renderScorecardAndUpcoming(view);
  }

  function setRange(rangeKey) {
    if (!RANGE_SPECS[rangeKey]) return;
    store.activeRange = rangeKey;
    store.isZoomed = false;
    dom.resetZoomBtn.hidden = true;

    for (let i = 0; i < dom.rangeTabs.length; i++) {
      const btn = dom.rangeTabs[i];
      const active = btn.getAttribute("data-range") === rangeKey;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    }

    const spec = RANGE_SPECS[rangeKey];
    if (CONFIG.demoMode) {
      renderAll();
      return;
    }

    if (rangeKey === "live") {
      refreshLiveAndToday(store.samples2sMap.size === 0);
    } else if (rangeKey === "today") {
      refreshLiveAndToday(false);
    } else {
      refreshHistoryRange(spec.daysParam);
    }
  }

  function setupInteractions() {
    for (let i = 0; i < dom.rangeTabs.length; i++) {
      dom.rangeTabs[i].addEventListener("click", function (ev) {
        const key = ev.currentTarget.getAttribute("data-range");
        setRange(key);
      });
    }

    dom.emptySwitchToday.addEventListener("click", function () {
      setRange("today");
    });

    dom.resetZoomBtn.addEventListener("click", function () {
      if (!currentViewForCharts || !chartBroadband || !chartVoice) return;
      store.isZoomed = false;
      dom.resetZoomBtn.hidden = true;
      chartBroadband.setScale("x", { min: currentViewForCharts.startTs, max: currentViewForCharts.endTs });
      chartVoice.setScale("x", { min: currentViewForCharts.startTs, max: currentViewForCharts.endTs });
    });

    if (typeof ResizeObserver !== "undefined") {
      let rafId = 0;
      const ro = new ResizeObserver(function () {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(function () {
          rafId = 0;
          if (chartBroadband) {
            const wA = Math.max(280, dom.chartBroadbandStage.clientWidth);
            if (Math.abs(wA - chartBroadband.width) >= 2) {
              chartBroadband.setSize({ width: wA, height: 268 });
            }
          }
          if (chartVoice) {
            const wB = Math.max(280, dom.chartVoiceStage.clientWidth);
            if (Math.abs(wB - chartVoice.width) >= 2) {
              chartVoice.setSize({ width: wB, height: 256 });
            }
          }
        });
      });
      ro.observe(dom.chartBroadbandStage);
      ro.observe(dom.chartVoiceStage);
    }

    if (!CONFIG.demoMode) {
      window.setInterval(function () {
        if (document.visibilityState === "hidden") return;
        const spec = RANGE_SPECS[store.activeRange];
        if (spec && spec.autoPoll) {
          refreshLiveAndToday(false);
        }
      }, CONFIG.livePollMs);

      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible") {
          const spec = RANGE_SPECS[store.activeRange];
          if (spec && spec.autoPoll) {
            refreshLiveAndToday(false);
          }
        }
      });
    }
  }

  setupInteractions();
  if (CONFIG.demoMode) {
    renderAll();
  } else {
    renderAll();
    refreshLiveAndToday(true);
  }
})();
