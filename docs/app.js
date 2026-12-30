(function () {
  "use strict";

  const I18N = window.MK_I18N;
  const RAW_CFG = window.MK_NOISE_CONFIG || {};
  const PARAMS = new URLSearchParams(window.location.search);
  const API_BASE = ((PARAMS.get("api") || RAW_CFG.apiBaseUrl || "http://127.0.0.1:8787").trim()).replace(/\/+$/, "");
  const POLL_MS = Math.max(1000, Number(RAW_CFG.livePollMs) || 5000);
  const DEMO_MODE = PARAMS.get("demo") === "1";

  const KT_STORAGE_MUSIC = "mk_noise_kt_music";
  const KT_STORAGE_VOICE = "mk_noise_kt_voice";

  const RANGES = {
    live: { key: "live", windowSec: 7200, days: 1, maxGapSec: 16, poll: true },
    today: { key: "today", windowSec: 86400, days: 1, maxGapSec: 210, poll: true },
    "7d": { key: "7d", windowSec: 7 * 86400, days: 7, maxGapSec: 240, poll: false },
    "14d": { key: "14d", windowSec: 14 * 86400, days: 14, maxGapSec: 240, poll: false }
  };

  const HERO_ICONS = {
    green: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>',
    amber: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    red: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19.1 5a10 10 0 0 1 0 14"/></svg>',
    idle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>'
  };

  const state = {
    lang: resolveInitialLang(),
    ktMusic: resolveInitialToggle(KT_STORAGE_MUSIC),
    ktVoice: resolveInitialToggle(KT_STORAGE_VOICE),
    reportDays: 1,
    chartRange: "live",
    liveData: null,
    history: {},
    historyAt: {},
    zoom: null,
    syncOk: false,
    lastSyncTs: 0,
    charts: { main: null, broadband: null, voice: null },
    meta: { main: null, broadband: null, voice: null }
  };

  const $ = (id) => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function resolveInitialLang() {
    const q = PARAMS.get("lang");
    if (q === "de" || q === "en") return q;
    try {
      const saved = localStorage.getItem("mk_noise_lang");
      if (saved === "de" || saved === "en") return saved;
    } catch (_) {}
    return "de";
  }

  function resolveInitialToggle(key) {
    try {
      const saved = localStorage.getItem(key);
      if (saved === "false") return false;
      if (saved === "true") return true;
    } catch (_) {}
    return true;
  }

  function computeSurchargeKt(laeq, leqSpeech, baseLaeq, baseSpeech, musicOn, voiceOn) {
    const bLaeq = Number.isFinite(baseLaeq) ? baseLaeq : 30.3;
    const bSpeech = Number.isFinite(baseSpeech) ? baseSpeech : 27.7;
    const broadbandDelta = laeq - bLaeq;
    const speechDelta = Number.isFinite(leqSpeech) ? (leqSpeech - bSpeech) : broadbandDelta;
    const voiceKt = !voiceOn ? 0 : (speechDelta >= 6.0 ? 6.0 : (speechDelta >= 3.5 ? 3.0 : 0));
    const musicKt = !musicOn ? 0 : ((broadbandDelta >= 2.0 || speechDelta >= 3.5) ? 3.0 : 0);
    const appliedKt = Math.min(6.0, Math.max(voiceKt, musicKt));
    const effectiveLr = laeq + appliedKt;
    return { appliedKt, effectiveLr, broadbandDelta, speechDelta, voiceKt, musicKt };
  }

  function evaluateSessionRow(row, base) {
    const bLaeq = Number.isFinite(row.pause_laeq) ? row.pause_laeq : base.laeq_l90;
    const bSpeech = Number.isFinite(row.pause_speech) ? row.pause_speech : base.speech_l90;
    const res = computeSurchargeKt(row.laeq, row.leq_speech, bLaeq, bSpeech, state.ktMusic, state.ktVoice);
    const limit = Number.isFinite(row.ta_limit_dba) ? row.ta_limit_dba : I18N.getTaLimit(row.start_ts);
    let status = "ok";
    if (res.effectiveLr > limit) {
      status = "elevated";
    } else if (res.effectiveLr > limit - 1.5 || res.speechDelta >= 6.0 || res.appliedKt >= 3.0) {
      status = "moderate";
    }
    return Object.assign({}, row, res, { ta_limit_dba: limit, status });
  }

  function logMean(vals) {
    let sum = 0;
    for (let i = 0; i < vals.length; i += 1) sum += Math.pow(10, vals[i] / 10);
    return 10 * Math.log10(sum / vals.length);
  }

  const getNowSec = () => (state.liveData && state.liveData.server_ts) || Math.floor(Date.now() / 1000);
  const getBaseline = () => (state.liveData && state.liveData.baseline) ||
    (state.history[state.reportDays] && state.history[state.reportDays].baseline) ||
    { laeq_l90: 30.3, speech_l90: 27.7, pause_minutes_used: 0 };
  const getMonitorState = () => (state.liveData && state.liveData.state) ||
    (state.history[1] && state.history[1].state) ||
    { active: false, runtime_state: "IDLE_SCHEDULE", hardware_floor_dba: 29.5, next_window_start_ts: null };

  function getAllSlots() {
    const byId = new Map();
    [state.liveData, state.history[1], state.history[7], state.history[14]].forEach((src) => {
      if (src && Array.isArray(src.course_slots)) src.course_slots.forEach((s) => byId.set(s.slot_id, s));
    });
    return Array.from(byId.values()).sort((a, b) => a.start_ts - b.start_ts);
  }

  function findSlotAt(tsSec, slots) {
    for (let i = 0; i < slots.length; i += 1) {
      if (tsSec >= slots[i].start_ts && tsSec <= slots[i].end_ts) return slots[i];
    }
    return null;
  }

  async function fetchJson(path) {
    const res = await fetch(API_BASE + path, { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
  }

  async function loadHistory(days, force) {
    if (DEMO_MODE) return state.history[days];
    if (!force && state.history[days] && Date.now() - (state.historyAt[days] || 0) < 45000) return state.history[days];
    const data = await fetchJson("/api/v1/history?days=" + days);
    state.history[days] = data;
    state.historyAt[days] = Date.now();
    return data;
  }

  async function pollLive(initial) {
    if (DEMO_MODE) return;
    const nowLocal = Math.floor(Date.now() / 1000);
    const existing = (state.liveData && state.liveData.samples_2s) || [];
    const lastTs = existing.length ? existing[existing.length - 1].ts : 0;
    const since = !initial && lastTs > nowLocal - 7200 ? Math.max(nowLocal - 7200, lastTs - 4) : nowLocal - 7200;

    try {
      const live = await fetchJson("/api/v1/live?since=" + since);
      const byTs = new Map();
      const cutoff = live.server_ts - 7200;
      existing.forEach((s) => { if (s.ts >= cutoff) byTs.set(s.ts, s); });
      (live.samples_2s || []).forEach((s) => { if (s.ts >= cutoff) byTs.set(s.ts, s); });
      live.samples_2s = Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
      state.liveData = live;
      state.syncOk = true;
      state.lastSyncTs = live.server_ts;
      if (Date.now() - (state.historyAt[state.reportDays] || 0) > 60000) {
        loadHistory(state.reportDays, true).then(renderReport).catch(() => {});
      }
      renderAll();
    } catch (_) {
      state.syncOk = false;
      renderSyncPill();
    }
  }

  function applyStaticLanguage() {
    const lang = state.lang;
    const dict = I18N.getStrings(lang);
    document.documentElement.lang = lang;
    document.title = lang === "en"
      ? "MK Noise Level Monitor — Guidance for Studio Floor & Mixer"
      : "MK Noise Level Monitor — Orientierungshilfe für Kursraum & Mischpult";
    for (const [id, text] of Object.entries(dict)) {
      const el = $(id);
      if (el) el.textContent = text;
    }
    document.querySelectorAll(".lang-btn").forEach((btn) => {
      const active = btn.dataset.lang === lang;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function setLanguage(lang) {
    if (lang !== "de" && lang !== "en") return;
    state.lang = lang;
    try { localStorage.setItem("mk_noise_lang", lang); } catch (_) {}
    applyStaticLanguage();
    renderAll();
  }

  function renderKtControls() {
    const base = getBaseline();
    $("chk-kt-music").checked = state.ktMusic;
    $("chk-kt-voice").checked = state.ktVoice;
    const pill = $("kt-active-pill");
    pill.textContent = I18N.formatKtPill(state.ktMusic, state.ktVoice, state.lang);
    pill.className = "win-badge " + ((state.ktMusic || state.ktVoice) ? "tone-noticeable" : "tone-neutral");
    $("leg-main-base").textContent = I18N.formatMainBaseLegend(base.laeq_l90, state.lang);
  }

  function renderSyncPill() {
    const pill = $("sync-pill"), text = $("sync-text"), lang = state.lang, st = getMonitorState();
    pill.classList.remove("is-live", "is-warn");
    if (DEMO_MODE) {
      pill.classList.add("is-live");
      text.textContent = (lang === "en" ? "Demo · " : "Vorschau · ") + I18N.formatHms(getNowSec());
      return;
    }
    if (!state.syncOk) {
      pill.classList.add("is-warn");
      text.textContent = lang === "en" ? "Connection retrying…" : "Verbindung wird geprüft…";
      return;
    }
    pill.classList.add("is-live");
    const active = st.active && st.runtime_state === "CAPTURING";
    text.textContent = (active ? "Live" : (lang === "en" ? "Standby" : "Ruhe")) + " · " + I18N.formatHms(state.lastSyncTs || getNowSec());
  }

  function getLatest16sWindow() {
    const samples = (state.liveData && state.liveData.samples_2s) || [];
    const st = getMonitorState();
    if (!st.active || st.runtime_state !== "CAPTURING" || !samples.length) return null;
    const latestTs = samples[samples.length - 1].ts;
    if (getNowSec() - latestTs > 45) return null;
    const win = samples.filter((s) => s.ts >= latestTs - 16);
    if (!win.length) return null;
    let lafmax = win[0].lafmax;
    for (const s of win) if (s.lafmax > lafmax) lafmax = s.lafmax;
    return { ts: latestTs, laeq: logMean(win.map((s) => s.laeq)), leqSpeech: logMean(win.map((s) => s.leq_speech)), lafmax };
  }

  function renderHero() {
    const lang = state.lang, nowSec = getNowSec(), st = getMonitorState(), base = getBaseline();
    const activeSlot = findSlotAt(nowSec, getAllSlots()), liveWin = getLatest16sWindow();
    const card = $("hero-card"), ctxEl = $("hero-session-context"), tipBox = $("hero-tip-box");
    const chipVoice = $("chip-voice"), chipMusic = $("chip-music");

    card.className = "hero-card";
    chipVoice.className = "diag-chip";
    chipMusic.className = "diag-chip";
    ctxEl.hidden = !activeSlot;
    if (activeSlot) {
      ctxEl.textContent = I18N.translateCategory(activeSlot.category, lang) + " · " + I18N.formatTimeRange(activeSlot.start_ts, activeSlot.end_ts, lang);
    }

    if (!liveWin) {
      const idleLimit = I18N.getTaLimit(nowSec);
      card.classList.add("state-idle");
      $("hero-icon").innerHTML = HERO_ICONS.idle;
      const copy = I18N.formatHeroCopy("idle", lang, { nextTs: st.next_window_start_ts, nowSec });
      $("hero-badge").textContent = copy.badge;
      $("hero-headline").textContent = copy.headline;
      $("hero-body").textContent = copy.body;
      $("mixer-dba-readout").textContent = I18N.formatMixerDbaReadout(null, null, idleLimit, base.laeq_l90, lang);
      tipBox.hidden = true;
      $("gauge-pin").style.left = "8%";
      $("gauge-track").setAttribute("aria-valuenow", "8");
      chipVoice.classList.add("tone-neutral");
      chipMusic.classList.add("tone-neutral");
      $("chip-voice-val").textContent = lang === "en" ? "Paused" : "Pausiert";
      $("chip-music-val").textContent = lang === "en" ? "Paused" : "Pausiert";
      return;
    }

    const taLimit = I18N.getTaLimit(liveWin.ts);
    const evalRes = computeSurchargeKt(liveWin.laeq, liveWin.leqSpeech, base.laeq_l90, base.speech_l90, state.ktMusic, state.ktVoice);
    const { appliedKt, effectiveLr, speechDelta } = evalRes;

    const isRed = effectiveLr > taLimit || liveWin.lafmax > taLimit + 10 || speechDelta >= 10.0;
    const isAmber = !isRed && (speechDelta >= 6.0 || effectiveLr > taLimit - 1.5 || (speechDelta >= 3.5 && appliedKt > 0));
    const kind = isRed ? "red" : isAmber ? "amber" : "green";

    card.classList.add("state-" + kind);
    $("hero-icon").innerHTML = HERO_ICONS[kind];
    const copy = I18N.formatHeroCopy(kind, lang, { voiceHigh: speechDelta >= 6.0 });
    $("hero-badge").textContent = copy.badge;
    $("hero-headline").textContent = copy.headline;
    $("hero-body").textContent = copy.body;
    $("mixer-dba-readout").textContent = I18N.formatMixerDbaReadout(liveWin, evalRes, taLimit, base.laeq_l90, lang);
    tipBox.hidden = kind === "green";
    if (!tipBox.hidden) {
      $("hero-tip-label").textContent = copy.tipLabel;
      $("hero-tip-text").textContent = copy.tipText;
    }

    const greenSpan = Math.max(1.5, (taLimit - 1.5) - base.laeq_l90);
    const pct = kind === "red"
      ? clamp(81 + Math.max(clamp((effectiveLr - taLimit) / 8, 0, 1), clamp((speechDelta - 10) / 5, 0, 1)) * 17, 81, 98)
      : kind === "amber"
        ? clamp(61 + Math.max(clamp((effectiveLr - (taLimit - 1.5)) / 1.5, 0, 1), speechDelta >= 6 ? clamp((speechDelta - 6) / 4, 0, 1) : 0.35) * 18, 61, 79)
        : clamp(4 + Math.max(clamp((effectiveLr - base.laeq_l90) / greenSpan, 0, 1), clamp(speechDelta / 6, 0, 1) * 0.9) * 55, 4, 59);
    $("gauge-pin").style.left = pct.toFixed(1) + "%";
    $("gauge-track").setAttribute("aria-valuenow", String(Math.round(pct)));

    const vStatus = speechDelta >= 10 ? "elevated" : speechDelta >= 6 ? "moderate" : "ok";
    chipVoice.classList.add(vStatus === "ok" ? "tone-good" : vStatus === "moderate" ? "tone-noticeable" : "tone-action");
    chipMusic.classList.add(effectiveLr > taLimit ? "tone-action" : effectiveLr > taLimit - 1.5 ? "tone-noticeable" : "tone-good");
    $("chip-voice-val").textContent = `${speechDelta >= 0 ? "+" : ""}${speechDelta.toFixed(1)} dB · ${I18N.formatStatusLabel(vStatus, lang)}`;
    $("chip-music-val").textContent = appliedKt > 0
      ? `${effectiveLr.toFixed(1)} / ${taLimit.toFixed(0)} dB(A) (+${appliedKt.toFixed(0)} dB)`
      : `${effectiveLr.toFixed(1)} / ${taLimit.toFixed(0)} dB(A)`;
  }

  function makeEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function renderReport() {
    const lang = state.lang, nowSec = getNowSec(), base = getBaseline(), hist = state.history[state.reportDays];
    const cutoff = nowSec - state.reportDays * 86400;
    const rawEntries = ((hist && hist.course_scorecard) || []).filter((e) => e.end_ts >= cutoff);
    const entries = rawEntries.map((row) => evaluateSessionRow(row, base));
    const okCount = entries.filter((e) => e.status === "ok").length;

    const badge = $("report-win-badge");
    badge.className = "win-badge " + (!entries.length ? "tone-neutral" : okCount === entries.length ? "tone-good" : "tone-noticeable");
    badge.textContent = I18N.formatWinBadge(okCount, entries.length, lang);

    const listEl = $("session-cards-list");
    listEl.textContent = "";
    if (!entries.length) {
      listEl.appendChild(makeEl("div", "session-empty-state", lang === "en" ? "No measured sessions in this period." : "Keine gemessenen Kurse in diesem Zeitraum."));
    } else {
      for (const entry of entries) {
        const card = makeEl("article", "session-row-card status-" + entry.status);
        const when = makeEl("div", "session-when-col");
        when.appendChild(makeEl("div", "session-time-line", I18N.formatDayLabel(entry.start_ts, lang, nowSec) + ", " + I18N.formatTimeRange(entry.start_ts, entry.end_ts, lang)));
        const catLine = makeEl("div", "session-cat-line");
        catLine.appendChild(makeEl("span", "", I18N.translateCategory(entry.category, lang)));
        if (entry.start_ts <= nowSec && nowSec <= entry.end_ts) {
          catLine.appendChild(makeEl("span", "live-mini-tag", lang === "en" ? "Live" : "Läuft"));
        }
        when.appendChild(catLine);

        const tone = entry.status === "ok" ? "tone-good" : entry.status === "moderate" ? "tone-noticeable" : "tone-action";
        const pill = makeEl("span", "status-badge-pill " + tone);
        const dot = makeEl("span", "status-badge-dot");
        dot.setAttribute("aria-hidden", "true");
        pill.appendChild(dot);
        pill.appendChild(makeEl("span", "", I18N.formatStatusLabel(entry.status, lang)));

        card.appendChild(when);
        card.appendChild(makeEl("p", "session-takeaway", I18N.formatSessionTakeaway(entry, lang)));
        card.appendChild(pill);
        listEl.appendChild(card);
      }
    }

    const upcomingEl = $("upcoming-chips");
    upcomingEl.textContent = "";
    const upcoming = getAllSlots().filter((s) => s.start_ts > nowSec).slice(0, 5);
    if (!upcoming.length) {
      upcomingEl.appendChild(makeEl("span", "upcoming-chip", lang === "en" ? "No upcoming windows scheduled" : "Keine weiteren Fenster geplant"));
      return;
    }
    for (const slot of upcoming) {
      const chip = makeEl("span", "upcoming-chip");
      chip.appendChild(makeEl("strong", "", I18N.translateCategory(slot.category, lang)));
      chip.appendChild(makeEl("span", "", I18N.formatDayLabel(slot.start_ts, lang, nowSec) + " · " + I18N.formatTimeRange(slot.start_ts, slot.end_ts, lang)));
      upcomingEl.appendChild(chip);
    }
  }

  function getRangePoints() {
    const spec = RANGES[state.chartRange], nowSec = getNowSec(), minTs = nowSec - spec.windowSec;
    const raw = spec.key === "live"
      ? (state.liveData && state.liveData.samples_2s) || []
      : spec.key === "today"
        ? (state.history[1] && state.history[1].rollups_1m) || (state.liveData && state.liveData.rollups_today_1m) || []
        : (state.history[spec.days] && state.history[spec.days].rollups_1m) || [];
    return raw
      .map((p) => ({ ts: p.ts !== undefined ? p.ts : p.minute_ts, laeq: p.laeq, lafmax: p.lafmax, leq_speech: p.leq_speech }))
      .filter((p) => p.ts >= minTs && p.ts <= nowSec)
      .sort((a, b) => a.ts - b.ts);
  }

  function buildGapAwareSeries(points, maxGapSec, mapPoint) {
    const xs = [], cols = [];
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i];
      if (i > 0 && p.ts - points[i - 1].ts > maxGapSec) {
        xs.push(points[i - 1].ts + 1);
        cols.forEach((col) => col.push(null));
      }
      const vals = mapPoint(p);
      if (!cols.length) vals.forEach(() => cols.push([]));
      xs.push(p.ts);
      vals.forEach((v, c) => cols[c].push(v));
    }
    return [xs, ...cols];
  }

  function drawCourseSpans(u, slots, lang) {
    const ctx = u.ctx, { left, top, width, height } = u.bbox, xMin = u.scales.x.min, xMax = u.scales.x.max;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, width, height);
    ctx.clip();
    ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "top";
    for (const slot of slots) {
      if (slot.end_ts < xMin || slot.start_ts > xMax) continue;
      const x1 = Math.max(left, u.valToPos(slot.start_ts, "x", true));
      const x2 = Math.min(left + width, u.valToPos(slot.end_ts, "x", true));
      if (x2 <= x1 + 2) continue;
      ctx.fillStyle = "rgba(37, 99, 235, 0.08)";
      ctx.fillRect(x1, top, x2 - x1, height);
      ctx.strokeStyle = "rgba(37, 99, 235, 0.24)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x1 + 0.5, top + 0.5, x2 - x1 - 1, height - 1);
      if (x2 - x1 > 58) {
        ctx.fillStyle = "rgba(29, 78, 216, 0.85)";
        ctx.fillText(I18N.translateCategory(slot.category, lang), x1 + 6, top + 5, x2 - x1 - 10);
      }
    }
    ctx.restore();
  }

  function fillClampedRun(u, xs, ys, startIdx, endIdx, yClipTop, yClipBot, yBase, color) {
    if (endIdx < startIdx || yClipBot <= yClipTop) return;
    const ctx = u.ctx, { left, width } = u.bbox;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, yClipTop, width, yClipBot - yClipTop);
    ctx.clip();
    ctx.fillStyle = color;
    ctx.beginPath();
    const firstX = u.valToPos(xs[startIdx], "x", true);
    ctx.moveTo(firstX, yBase);
    for (let i = startIdx; i <= endIdx; i += 1) {
      ctx.lineTo(u.valToPos(xs[i], "x", true), u.valToPos(ys[i], "y", true));
    }
    ctx.lineTo(u.valToPos(xs[endIdx], "x", true), yBase);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawMainThresholdFills(u) {
    const xs = u.data[0], effs = u.data[1], limits = u.data[3], kts = (state.meta.main && state.meta.main.kts) || [];
    if (!xs || !xs.length) return;
    const { top, height } = u.bbox, bot = top + height;

    let i = 0;
    while (i < xs.length) {
      if (effs[i] === null || effs[i] === undefined || limits[i] === null || limits[i] === undefined) {
        i += 1;
        continue;
      }
      const lim = limits[i];
      let j = i, hasRed = effs[i] > lim;
      while (j + 1 < xs.length && effs[j + 1] !== null && effs[j + 1] !== undefined && limits[j + 1] === lim) {
        j += 1;
        if (effs[j] > lim) hasRed = true;
      }
      const yLim = u.valToPos(lim, "y", true);
      if (hasRed && yLim > top) {
        fillClampedRun(u, xs, effs, i, j, top, Math.min(bot, yLim), Math.min(bot, yLim), "rgba(220, 38, 38, 0.20)");
      }
      i = j + 1;
    }

    i = 0;
    while (i < xs.length) {
      if (effs[i] === null || effs[i] === undefined || limits[i] === null || limits[i] === undefined || !(kts[i] > 0)) {
        i += 1;
        continue;
      }
      const lim = limits[i];
      let j = i, hasAmber = effs[i] > lim - 1.5;
      while (j + 1 < xs.length && effs[j + 1] !== null && effs[j + 1] !== undefined && limits[j + 1] === lim && kts[j + 1] > 0) {
        j += 1;
        if (effs[j] > lim - 1.5) hasAmber = true;
      }
      const yLim = u.valToPos(lim, "y", true);
      const yAmberFloor = u.valToPos(lim - 1.5, "y", true);
      if (hasAmber) {
        fillClampedRun(u, xs, effs, i, j, Math.max(top, yLim), Math.min(bot, yAmberFloor), Math.min(bot, yAmberFloor), "rgba(245, 158, 11, 0.16)");
      }
      i = j + 1;
    }
  }

  const formatAxisTime = (vals, isMultiDay) => vals.map((v) => !Number.isFinite(v)
    ? ""
    : (isMultiDay ? I18N.formatDayLabel(v, state.lang, getNowSec()) + " " : "") + I18N.formatTimeShort(v));

  const getZoomExtents = (points) => state.zoom || { min: points[0].ts, max: Math.max(points[0].ts + 60, points[points.length - 1].ts) };

  function handleSelectZoom(u) {
    if (u.select.width <= 4) return;
    const min = u.posToVal(u.select.left, "x"), max = u.posToVal(u.select.left + u.select.width, "x");
    if (max > min + 10) {
      state.zoom = { min, max };
      $("reset-zoom-btn").hidden = false;
      renderMainChart();
      if ($("tech-drawer").open) renderTechCharts();
    }
    u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
  }

  function makePlotOpts(cfg) {
    return {
      width: cfg.width,
      height: cfg.height,
      padding: [10, 12, 0, 0],
      legend: { show: false },
      cursor: { sync: { key: cfg.syncKey }, drag: { x: true, y: false, dist: 8 } },
      scales: { x: { time: false, min: cfg.ext.min, max: cfg.ext.max }, y: cfg.yScale || { auto: true } },
      axes: [
        { stroke: "#64748b", grid: { stroke: "rgba(148, 163, 184, 0.18)" }, values: (_u, vals) => formatAxisTime(vals, cfg.isMultiDay) },
        { stroke: "#64748b", size: cfg.yAxisSize || 52, grid: { stroke: "rgba(148, 163, 184, 0.2)" }, values: cfg.yValues }
      ],
      series: cfg.series,
      hooks: cfg.hooks
    };
  }

  function renderMainChart() {
    const lang = state.lang, spec = RANGES[state.chartRange], points = getRangePoints();
    const base = getBaseline();
    $("leg-main-base").textContent = I18N.formatMainBaseLegend(base.laeq_l90, lang);
    const emptyEl = $("empty-main"), mount = $("chart-main");
    if (!points.length) {
      if (state.charts.main) { state.charts.main.destroy(); state.charts.main = null; }
      emptyEl.hidden = false;
      $("empty-main-msg").textContent = spec.key === "live"
        ? (lang === "en" ? "No active measurement window right now" : "Aktuell kein aktives Messfenster")
        : (lang === "en" ? "No measurements in selected period" : "Keine Messwerte im gewählten Zeitraum");
      $("empty-main-sub").textContent = lang === "en"
        ? "Readings appear automatically around scheduled session windows."
        : "Messwerte erscheinen automatisch rund um geplante Kurszeiten.";
      $("empty-switch-today").hidden = spec.key !== "live";
      $("main-cursor-readout").textContent = lang === "en" ? "Move pointer over timeline for details" : "Bewege Maus oder Finger über den Verlauf für Details";
      return;
    }

    emptyEl.hidden = true;
    const slots = getAllSlots(), ext = getZoomExtents(points);
    const width = Math.max(280, $("chart-main-stage").clientWidth || 640);
    const kts = [];
    const built = buildGapAwareSeries(points, spec.maxGapSec, (p) => {
      const taLimit = I18N.getTaLimit(p.ts);
      const res = computeSurchargeKt(p.laeq, p.leq_speech, base.laeq_l90, base.speech_l90, state.ktMusic, state.ktVoice);
      return [
        Number(res.effectiveLr.toFixed(2)),
        Number(p.laeq.toFixed(2)),
        taLimit,
        Number(base.laeq_l90.toFixed(2)),
        res.appliedKt
      ];
    });
    const data = built.slice(0, 5);
    for (let idx = 0; idx < built[5].length; idx += 1) kts.push(built[5][idx]);
    state.meta.main = { slots, kts, baseLaeq: base.laeq_l90 };

    if (state.charts.main) {
      state.charts.main.setData(data);
      state.charts.main.setScale("x", ext);
      state.charts.main.setSize({ width, height: 268 });
      return;
    }

    const steppedPath = (window.uPlot && uPlot.paths && uPlot.paths.stepped) ? uPlot.paths.stepped({ align: 1 }) : undefined;

    state.charts.main = new uPlot(makePlotOpts({
      width, height: 268, syncKey: "mk-main", ext, isMultiDay: spec.days > 1, yAxisSize: 60,
      yScale: {
        auto: true,
        range: (_u, min, max) => {
          const b = (state.meta.main && state.meta.main.baseLaeq) || 30.3;
          const lo = Math.min(23, Math.floor(b - 3), Number.isFinite(min) ? Math.floor(min) : 23);
          const hi = Math.max(42, Number.isFinite(max) ? Math.ceil(max + 2) : 42);
          return [lo, hi];
        }
      },
      yValues: (_u, vals) => vals.map((v) => v.toFixed(0) + " dB(A)"),
      series: [
        {},
        { stroke: "#0f766e", width: 2.5, spanGaps: false },
        { stroke: "#2563eb", width: 1.55, dash: [5, 4], spanGaps: false },
        { stroke: "#dc2626", width: 1.65, dash: [7, 4], spanGaps: false, paths: steppedPath },
        { stroke: "#64748b", width: 1.45, dash: [2, 4], spanGaps: false }
      ],
      hooks: {
        drawClear: [(u) => drawCourseSpans(u, (state.meta.main && state.meta.main.slots) || [], state.lang)],
        drawAxes: [(u) => drawMainThresholdFills(u)],
        setSelect: [handleSelectZoom],
        setCursor: [(u) => {
          const idx = u.cursor.idx, el = $("main-cursor-readout"), l = state.lang;
          if (idx === null || idx === undefined || u.data[1][idx] === null || u.data[1][idx] === undefined) {
            el.textContent = l === "en" ? "Move pointer over timeline for details" : "Bewege Maus oder Finger über den Verlauf für Details";
            return;
          }
          const meta = state.meta.main || {};
          const slot = findSlotAt(u.data[0][idx], meta.slots || []);
          el.textContent = I18N.formatMainCursorReadout({
            ts: u.data[0][idx],
            slot,
            effectiveLr: u.data[1][idx],
            rawLaeq: u.data[2][idx],
            taLimit: u.data[3][idx],
            baseLaeq: u.data[4][idx],
            appliedKt: (meta.kts && meta.kts[idx]) || 0
          }, l);
        }]
      }
    }), data, mount);
  }

  function renderTechCards() {
    const lang = state.lang, base = getBaseline(), st = getMonitorState(), points = getRangePoints();
    const latestPt = getLatest16sWindow() || (points.length ? {
      ts: points[points.length - 1].ts, laeq: points[points.length - 1].laeq,
      lafmax: points[points.length - 1].lafmax, leqSpeech: points[points.length - 1].leq_speech
    } : null);

    $("card-l90-broadband").textContent = base.laeq_l90.toFixed(1);
    $("card-l90-speech").textContent = base.speech_l90.toFixed(1) + " dB";
    $("card-baseline-window").textContent = lang === "en" ? `${base.pause_minutes_used || 0} min pause` : `${base.pause_minutes_used || 0} Min. Pause`;
    $("card-floor-note").textContent = `~${(st.hardware_floor_dba || 29.5).toFixed(1)} dB(A)`;

    const refTa = I18N.getTaLimit(latestPt ? latestPt.ts : getNowSec());
    $("card-ta-period").textContent = refTa === 25
      ? (lang === "en" ? "TA Lärm No. 6.2 (Night)" : "TA Lärm Nr. 6.2 (Nacht)")
      : (lang === "en" ? "TA Lärm No. 6.2 (Day)" : "TA Lärm Nr. 6.2 (Tag)");
    $("card-ta-limit").textContent = refTa.toFixed(1) + " dB(A)";
    $("card-lafmax-ceil").textContent = (refTa + 10).toFixed(1) + " dB(A)";

    if (!latestPt) {
      ["card-broadband-stamp", "card-laeq-val", "card-ta-margin", "card-lafmax-val", "card-lafmax-headroom", "card-voice-delta", "card-voice-abs"].forEach((id) => { $(id).textContent = "—"; });
      $("card-ta-badge").className = "guidance-pill tone-neutral";
      $("card-ta-badge").textContent = "TA Lärm";
      $("card-voice-pill").className = "guidance-pill tone-neutral";
      $("card-voice-pill").textContent = "—";
      return;
    }

    const margin = refTa - latestPt.laeq, peakHeadroom = refTa + 10 - latestPt.lafmax, vDelta = latestPt.leqSpeech - base.speech_l90;
    $("card-broadband-stamp").textContent = I18N.formatTimeShort(latestPt.ts);
    $("card-laeq-val").textContent = latestPt.laeq.toFixed(1);
    $("card-ta-margin").textContent = (margin >= 0 ? "+" : "") + margin.toFixed(1) + " dB";
    $("card-ta-badge").className = "guidance-pill " + (margin >= 1 ? "tone-good" : margin >= 0 ? "tone-noticeable" : "tone-action");
    $("card-ta-badge").textContent = margin >= 0 ? (lang === "en" ? "Below limit" : "Unter Richtwert") : (lang === "en" ? "Above limit" : "Über Richtwert");
    $("card-lafmax-val").textContent = latestPt.lafmax.toFixed(1);
    $("card-lafmax-headroom").textContent = (peakHeadroom >= 0 ? "+" : "") + peakHeadroom.toFixed(1) + " dB";
    $("card-voice-delta").textContent = (vDelta >= 0 ? "+" : "") + vDelta.toFixed(1);
    $("card-voice-abs").textContent = latestPt.leqSpeech.toFixed(1) + " dB";
    const vStatus = vDelta >= 10 ? "elevated" : vDelta >= 6 ? "moderate" : "ok";
    $("card-voice-pill").className = "guidance-pill " + (vStatus === "ok" ? "tone-good" : vStatus === "moderate" ? "tone-noticeable" : "tone-action");
    $("card-voice-pill").textContent = I18N.formatStatusLabel(vStatus, lang);
  }

  function renderTechCharts() {
    if (!$("tech-drawer").open) return;
    const spec = RANGES[state.chartRange], points = getRangePoints();
    if (!points.length) {
      ["broadband", "voice"].forEach((k) => { if (state.charts[k]) { state.charts[k].destroy(); state.charts[k] = null; } });
      return;
    }

    const base = getBaseline(), slots = getAllSlots(), ext = getZoomExtents(points);
    const dataA = buildGapAwareSeries(points, spec.maxGapSec, (p) => [p.laeq, p.lafmax, I18N.getTaLimit(p.ts), base.laeq_l90]);
    const dataB = buildGapAwareSeries(points, spec.maxGapSec, (p) => [p.leq_speech, base.speech_l90, base.speech_l90 + 6, base.speech_l90 + 10]);
    state.meta.broadband = { slots };
    state.meta.voice = { slots };

    const configs = [
      {
        key: "broadband", stage: $("chart-broadband-stage"), mount: $("chart-broadband"), data: dataA,
        series: [{}, { stroke: "#1d4ed8", width: 2, spanGaps: false }, { stroke: "#7c3aed", width: 1.5, spanGaps: false }, { stroke: "#dc2626", width: 1.6, dash: [6, 5], spanGaps: false }, { stroke: "#64748b", width: 1.3, dash: [3, 4], spanGaps: false }],
        onCursor: (u, i) => {
          const ok = i !== null && i !== undefined && u.data[1][i] !== null;
          $("cursor-broadband-time").textContent = ok ? I18N.formatTimeShort(u.data[0][i]) : "—";
          $("val-broadband-laeq").textContent = ok ? u.data[1][i].toFixed(1) : "—";
          $("val-broadband-lafmax").textContent = ok ? u.data[2][i].toFixed(1) : "—";
          $("val-broadband-ta").textContent = ok ? u.data[3][i].toFixed(1) : "—";
          $("val-broadband-l90").textContent = ok ? u.data[4][i].toFixed(1) : "—";
        }
      },
      {
        key: "voice", stage: $("chart-voice-stage"), mount: $("chart-voice"), data: dataB,
        series: [{}, { stroke: "#0f766e", width: 2, spanGaps: false }, { stroke: "#64748b", width: 1.3, dash: [3, 4], spanGaps: false }, { stroke: "#d97706", width: 1.4, dash: [6, 5], spanGaps: false }, { stroke: "#dc2626", width: 1.4, dash: [6, 5], spanGaps: false }],
        onCursor: (u, i) => {
          const ok = i !== null && i !== undefined && u.data[1][i] !== null;
          $("cursor-voice-time").textContent = ok ? I18N.formatTimeShort(u.data[0][i]) : "—";
          $("val-voice-leq").textContent = ok ? u.data[1][i].toFixed(1) : "—";
          $("val-voice-delta").textContent = ok ? ((u.data[1][i] - u.data[2][i] >= 0 ? "+" : "") + (u.data[1][i] - u.data[2][i]).toFixed(1) + " dB") : "—";
          $("val-voice-l90").textContent = ok ? u.data[2][i].toFixed(1) : "—";
          $("val-voice-p6").textContent = ok ? u.data[3][i].toFixed(1) : "—";
          $("val-voice-p10").textContent = ok ? u.data[4][i].toFixed(1) : "—";
        }
      }
    ];

    for (const cfg of configs) {
      const width = Math.max(280, cfg.stage.clientWidth || 640);
      if (state.charts[cfg.key]) {
        state.charts[cfg.key].setData(cfg.data);
        state.charts[cfg.key].setScale("x", ext);
        state.charts[cfg.key].setSize({ width, height: 244 });
        continue;
      }
      state.charts[cfg.key] = new uPlot(makePlotOpts({
        width, height: 244, syncKey: "mk-tech", ext, isMultiDay: spec.days > 1,
        yValues: (_u, vals) => vals.map((v) => v.toFixed(0) + " dB"),
        series: cfg.series,
        hooks: {
          drawClear: [(u) => drawCourseSpans(u, (state.meta[cfg.key] && state.meta[cfg.key].slots) || [], state.lang)],
          setCursor: [(u) => cfg.onCursor(u, u.cursor.idx)],
          setSelect: [handleSelectZoom]
        }
      }), cfg.data, cfg.mount);
    }
  }

  function renderAll() {
    renderKtControls();
    renderSyncPill();
    renderHero();
    renderReport();
    renderMainChart();
    renderTechCards();
    if ($("tech-drawer").open) renderTechCharts();
  }

  function bindEvents() {
    document.querySelectorAll(".lang-btn").forEach((btn) => btn.addEventListener("click", () => setLanguage(btn.dataset.lang)));

    const onKtToggle = () => {
      state.ktMusic = $("chk-kt-music").checked;
      state.ktVoice = $("chk-kt-voice").checked;
      try {
        localStorage.setItem(KT_STORAGE_MUSIC, state.ktMusic ? "true" : "false");
        localStorage.setItem(KT_STORAGE_VOICE, state.ktVoice ? "true" : "false");
      } catch (_) {}
      renderKtControls();
      renderHero();
      renderReport();
      renderMainChart();
    };
    $("chk-kt-music").addEventListener("change", onKtToggle);
    $("chk-kt-voice").addEventListener("change", onKtToggle);

    document.querySelectorAll(".report-range-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        state.reportDays = Number(btn.dataset.days) || 1;
        document.querySelectorAll(".report-range-btn").forEach((b) => {
          b.classList.toggle("is-active", b === btn);
          b.setAttribute("aria-selected", b === btn ? "true" : "false");
        });
        await loadHistory(state.reportDays, false).catch(() => {});
        renderReport();
      });
    });

    const selectChartRange = async (rangeKey) => {
      if (!RANGES[rangeKey]) return;
      state.chartRange = rangeKey;
      state.zoom = null;
      $("reset-zoom-btn").hidden = true;
      document.querySelectorAll(".range-tab").forEach((b) => {
        const active = b.dataset.range === rangeKey;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      if (rangeKey !== "live") await loadHistory(RANGES[rangeKey].days, false).catch(() => {});
      renderMainChart();
      renderTechCards();
      if ($("tech-drawer").open) renderTechCharts();
    };

    document.querySelectorAll(".range-tab").forEach((btn) => btn.addEventListener("click", () => selectChartRange(btn.dataset.range)));
    $("empty-switch-today").addEventListener("click", () => selectChartRange("today"));
    $("reset-zoom-btn").addEventListener("click", () => {
      state.zoom = null;
      $("reset-zoom-btn").hidden = true;
      renderMainChart();
      if ($("tech-drawer").open) renderTechCharts();
    });
    $("tech-drawer").addEventListener("toggle", () => { if ($("tech-drawer").open) requestAnimationFrame(renderTechCharts); });

    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => {
        const mw = $("chart-main-stage").clientWidth;
        if (state.charts.main && mw > 0) state.charts.main.setSize({ width: mw, height: 268 });
        if ($("tech-drawer").open) {
          const bw = $("chart-broadband-stage").clientWidth, vw = $("chart-voice-stage").clientWidth;
          if (state.charts.broadband && bw > 0) state.charts.broadband.setSize({ width: bw, height: 244 });
          if (state.charts.voice && vw > 0) state.charts.voice.setSize({ width: vw, height: 244 });
        }
      });
      ro.observe($("chart-main-stage"));
      ro.observe($("chart-broadband-stage"));
      ro.observe($("chart-voice-stage"));
    }
  }

  async function init() {
    applyStaticLanguage();
    bindEvents();
    if (DEMO_MODE) {
      const demo = I18N.generateDemoData(Math.floor(Date.now() / 1000));
      $("demo-badge").hidden = false;
      state.liveData = {
        server_ts: demo.server_ts, state: demo.state, baseline: demo.baseline, samples_2s: demo.samples_2s,
        rollups_today_1m: demo.rollups_1m.filter((r) => r.minute_ts >= demo.server_ts - 86400), course_slots: demo.course_slots
      };
      [1, 7, 14].forEach((d) => {
        state.history[d] = {
          server_ts: demo.server_ts, days: d, state: demo.state, baseline: demo.baseline,
          rollups_1m: demo.rollups_1m.filter((r) => r.minute_ts >= demo.server_ts - d * 86400),
          course_slots: demo.course_slots, course_scorecard: demo.course_scorecard.filter((e) => e.end_ts >= demo.server_ts - d * 86400)
        };
      });
      state.syncOk = true;
      state.lastSyncTs = demo.server_ts;
      renderAll();
      return;
    }
    await Promise.all([pollLive(true), loadHistory(1, true).catch(() => {})]);
    renderAll();
    setInterval(() => { if (RANGES[state.chartRange].poll) pollLive(false); }, POLL_MS);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
