(function () {
  "use strict";

  const TZ = (window.MK_NOISE_CONFIG && window.MK_NOISE_CONFIG.timezone) || "Europe/Berlin";

  const CATEGORIES = {
    "Fitness Session": { de: "Fitness-Kurs", en: "Fitness Session" },
    "Pilates Session": { de: "Pilates-Kurs", en: "Pilates Session" },
    "Yoga Session": { de: "Yoga-Kurs", en: "Yoga Session" },
    "Functional Training": { de: "Functional Training", en: "Functional Training" },
    "Mindfulness Session": { de: "Mindfulness-Kurs", en: "Mindfulness Session" },
    "Scheduled Session": { de: "Geplanter Kurs", en: "Scheduled Session" }
  };

  const PAIRS = {
    "demo-badge": ["Vorschau-Beispieldaten", "Preview Demo Data"],
    "app-subtitle": ["Orientierungshilfe für Kursraum & Mischpult", "Guidance for Studio Floor & Mixer"],
    "mixer-title": ["Übertragung nach oben", "Transmission Upstairs"],
    "mixer-window-note": ["16-Sek.-Glättung", "16s smoothing"],
    "gauge-lbl-green": ["Ruhig (Ziel)", "Quiet (Target)"],
    "gauge-lbl-amber": ["Spürbar", "Noticeable"],
    "gauge-lbl-red": ["Zu laut", "Too loud"],
    "chip-voice-label": ["Stimme / Headset:", "Voice / Headset:"],
    "chip-music-label": ["Musik & Gesamtpegel:", "Music & Overall Level:"],
    "report-heading": ["Kurs-Rückblick: Was klappt gut, wo nachjustieren?", "Session Review: What works well, where to adjust?"],
    "report-tab-1d": ["Heute", "Today"],
    "report-tab-7d": ["Letzte 7 Tage", "Last 7 Days"],
    "report-tab-14d": ["14 Tage", "14 Days"],
    "upcoming-heading": ["Nächste Messfenster:", "Next Windows:"],
    "timeline-heading": ["Zeitverlauf: Wie stark trägt Schall nach oben?", "Timeline: How much sound carries upstairs?"],
    "timeline-subtitle": [
      "Anstieg über den stillen Raum-Ruhepegel (0 dB = Ruhe · ab +6 dB spürbar · ab +10 dB deutlich hörbar)",
      "Rise above quiet room floor (0 dB = quiet · +6 dB noticeable · +10 dB clearly audible)"
    ],
    "reset-zoom-btn": ["Zoom zurücksetzen", "Reset zoom"],
    "tab-live": ["Live (2 Std.)", "Live (2h)"],
    "tab-today": ["Heute", "Today"],
    "tab-7d": ["7 Tage", "7 Days"],
    "tab-14d": ["14 Tage", "14 Days"],
    "leg-main-line": ["Übertragung (+dB)", "Transmission (+dB)"],
    "leg-main-p6": ["Spürbar (+6 dB)", "Noticeable (+6 dB)"],
    "leg-main-p10": ["Deutlich hörbar (+10 dB)", "Clearly audible (+10 dB)"],
    "leg-main-slot": ["Kursfenster", "Session window"],
    "empty-switch-today": ["Auf „Heute“ wechseln", "Switch to \"Today\""],
    "tips-heading": ["Warum trägt die Stimme stärker als die Musik?", "Why does voice carry further than music?"],
    "tip-1-title": ["Hochton & Musik-Details werden gebremst", "High frequencies & music details are damped"],
    "tip-1-body": ["Die Decke dämpft hohe Töne über 1.600 Hz bereits um ca. 16–18 dB.", "The ceiling already attenuates high tones above 1,600 Hz by roughly 16–18 dB."],
    "tip-2-title": ["Stimm-Frequenzen gehen durch den Beton", "Voice frequencies pass through concrete"],
    "tip-2-body": ["Genau der Stimm-Bereich (200–1.000 Hz) überträgt sich über die Deckenstruktur fast ungefiltert.", "The vocal band (200–1,000 Hz) travels through the ceiling structure almost unfiltered."],
    "tip-3-title": ["Kleiner Dreh am Headset reicht", "A small turn on the headset is enough"],
    "tip-3-body": [
      "Headset-Gain leicht senken oder Stimm-Mitten (250–1.000 Hz) am Mischpult etwas rausnehmen — die Kurs-Energie bleibt erhalten.",
      "Lower headset gain slightly or trim vocal mids (250–1,000 Hz) at the mixer — class energy stays intact."
    ],
    "tech-drawer-title": ["Technische Messdaten, dB(A)-Kurven & TA Lärm Nr. 6.2 einblenden", "Show technical readings, dB(A) curves & TA Lärm No. 6.2"],
    "tech-card1-title": ["Breitband LAeq dB(A)", "Broadband LAeq dB(A)"],
    "tech-card1-sub": ["Differenz zum Richtwert", "Margin to limit"],
    "tech-card2-title": ["Spitzenpegel LAFmax", "Fast Peak LAFmax"],
    "tech-card2-stamp": ["125 ms Fast", "125 ms Fast"],
    "tech-card2-ceil-lbl": ["TA Lärm Spitzen-Richtwert", "TA Lärm peak limit"],
    "tech-card2-status-lbl": ["Spitzen-Reserve", "Peak headroom"],
    "tech-card3-title": ["200–1.000 Hz Leq & Delta", "200–1,000 Hz Leq & Delta"],
    "tech-card3-unit": ["dB ggü. Ruhe", "dB vs. quiet"],
    "tech-card3-bands-lbl": ["Schwellen", "Thresholds"],
    "tech-card4-title": ["Ruhepegel-Basis L90", "Quiet Pause Baseline L90"],
    "tech-card4-floor-lbl": ["Eigenrauschen Kapsel", "Capsule self-noise"],
    "tech-chartA-title": ["Breitband-Innenpegel dB(A) vs. TA Lärm Nr. 6.2 (35 / 25 dB(A))", "Broadband Indoor Level dB(A) vs. TA Lärm No. 6.2 (35 / 25 dB(A))"],
    "tech-chartA-sub": [
      "Energieäquivalenter LAeq, 125-ms-Spitzenpegel LAFmax, gestufter Tag/Nacht-Richtwert und Kursfenster",
      "Energy-equivalent LAeq, 125 ms peak LAFmax, stepped day/night limit, and session windows"
    ],
    "tech-chartB-title": ["Stimm-Frequenzband (200–1.000 Hz) Leq & Ruhepegel-Abstand", "Voice Frequency Band (200–1,000 Hz) Leq & Quiet Margin"],
    "tech-chartB-sub": [
      "Bandbegrenzter 200–1.000-Hz-Pegel relativ zur L90-Ruhebasis (+6 dB spürbar, +10 dB deutlich hörbar)",
      "Band-limited 200–1,000 Hz level relative to L90 quiet baseline (+6 dB noticeable, +10 dB clearly audible)"
    ],
    "legal-line-1": [
      "Orientierender Trend-Hinweis: Die Messwerte stammen von einem gegen ein Referenzmessgerät abgeglichenen USB-Kondensatormikrofon und dienen der internen Orientierung relativ zum Raum-Ruhepegel sowie zur TA Lärm Nr. 6.2 (35 dB(A) tags / 25 dB(A) nachts) — keine geeichte Messung der Klasse 1/2 nach DIN EN 61672.",
      "Indicative trend guidance: Readings come from a USB condenser microphone cross-checked against a reference meter for internal orientation relative to room background and TA Lärm No. 6.2 (35 dB(A) day / 25 dB(A) night) — not a Class 1/2 calibrated meter per DIN EN 61672."
    ],
    "legal-line-2": [
      "§ 201 StGB & Datenschutz (DSGVO): Alle Pegelwerte werden ausschließlich flüchtig im Arbeitsspeicher als reine Dezibel-Zahlen berechnet; es werden zu keinem Zeitpunkt Audio-, Sprach- oder Tonaufnahmen gespeichert oder übertragen, und kurze lokale Raumgeräusche werden automatisch herausgefiltert.",
      "§ 201 StGB & GDPR Privacy: All decibel figures are computed transiently in memory only; no audio, speech, or sound recordings are ever stored or transmitted, and brief local room transients are automatically filtered out."
    ]
  };

  const DTF = {
    hour: new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }),
    hm: new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }),
    dayKey: new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }),
    dayDe: new Intl.DateTimeFormat("de-DE", { timeZone: TZ, weekday: "short", day: "2-digit", month: "2-digit" }),
    dayEn: new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" }),
    hms: new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" })
  };

  const getBerlinHour = (tsSec) => parseInt(DTF.hour.format(new Date(tsSec * 1000)), 10) % 24;
  const getTaLimit = (tsSec) => {
    const h = getBerlinHour(tsSec);
    return (h >= 22 || h < 6) ? 25.0 : 35.0;
  };
  const formatTimeShort = (tsSec) => DTF.hm.format(new Date(tsSec * 1000));
  const formatTime = (tsSec, lang) => formatTimeShort(tsSec) + (lang === "en" ? "" : " Uhr");
  const formatHms = (tsSec) => DTF.hms.format(new Date(tsSec * 1000));
  const formatTimeRange = (s, e, lang) => formatTimeShort(s) + "–" + formatTimeShort(e) + (lang === "en" ? "" : " Uhr");

  function formatDayLabel(tsSec, lang, nowSec) {
    const ref = nowSec || Math.floor(Date.now() / 1000);
    const tsKey = DTF.dayKey.format(new Date(tsSec * 1000));
    if (tsKey === DTF.dayKey.format(new Date(ref * 1000))) return lang === "en" ? "Today" : "Heute";
    if (tsKey === DTF.dayKey.format(new Date((ref - 86400) * 1000))) return lang === "en" ? "Yesterday" : "Gestern";
    return (lang === "en" ? DTF.dayEn : DTF.dayDe).format(new Date(tsSec * 1000));
  }

  function translateCategory(cat, lang) {
    const entry = CATEGORIES[cat];
    return entry ? (entry[lang] || entry.de) : String(cat || "");
  }

  function getStrings(lang) {
    const idx = lang === "en" ? 1 : 0;
    const out = {};
    for (const [k, pair] of Object.entries(PAIRS)) out[k] = pair[idx];
    return out;
  }

  function formatStatusLabel(status, lang) {
    const map = lang === "en"
      ? { ok: "Quiet upstairs", moderate: "Noticeable", elevated: "Too loud" }
      : { ok: "Oben ruhig", moderate: "Spürbar", elevated: "Zu laut" };
    return map[status] || status;
  }

  function formatWinBadge(greenCount, totalCount, lang) {
    if (!totalCount) return lang === "en" ? "No sessions yet" : "Noch keine Kurse";
    return lang === "en"
      ? `${greenCount} of ${totalCount} sessions in green zone`
      : `${greenCount} von ${totalCount} Kursen im grünen Bereich`;
  }

  function formatHeroCopy(kind, lang, ctx) {
    const en = lang === "en";
    if (kind === "idle") {
      const next = ctx.nextTs ? `${formatDayLabel(ctx.nextTs, lang, ctx.nowSec)}, ${formatTime(ctx.nextTs, lang)}` : null;
      return {
        badge: en ? "Standby" : "Ruhemodus",
        headline: en ? "Standby — No active session window" : "Ruhemodus — Aktuell kein gemessenes Kursfenster",
        body: next
          ? (en ? `Only measures around scheduled sessions. Next window: ${next}.` : `Es wird nur rund um geplante Kurszeiten gemessen. Nächstes Fenster: ${next}.`)
          : (en ? "Only measures around scheduled session windows." : "Es wird nur rund um geplante Kurszeiten gemessen."),
        tipLabel: "", tipText: ""
      };
    }
    if (kind === "green") {
      return {
        badge: en ? "Quiet Upstairs" : "Oben ruhig",
        headline: en ? "All good — Upstairs stays quiet" : "Alles gut — Oben bleibt es ruhig",
        body: en
          ? "Voice and music sit comfortably in the green target zone. Keep current mixer and headset settings."
          : "Stimme und Musik liegen entspannt im grünen Zielbereich. Aktuelle Einstellung am Mischpult einfach beibehalten.",
        tipLabel: "", tipText: ""
      };
    }
    if (kind === "amber") {
      return {
        badge: en ? "Noticeable" : "Spürbar",
        headline: en ? "Voice or level getting noticeable upstairs" : "Stimme oder Pegel oben langsam spürbar",
        body: en
          ? "Transmission has crossed into the amber caution band. A small trim keeps the floor above quiet."
          : "Die Übertragung bewegt sich in den gelben Bereich. Eine kleine Korrektur hält die Wohnung darüber ruhig.",
        tipLabel: en ? "Mixer Tip:" : "Tipp am Mischpult:",
        tipText: ctx.voiceHigh
          ? (en ? "Turn headset gain down by ~1–2 dB or trim 250–1,000 Hz slightly." : "Headset-Gain ca. 1–2 dB zurücknehmen oder Stimm-Mitten (250–1.000 Hz) leicht absenken.")
          : (en ? "Lower master output slightly so the room stays under the reference threshold." : "Master-Pegel minimal zurücknehmen, damit der Raum sicher unter dem Richtwert bleibt.")
      };
    }
    return {
      badge: en ? "Too Loud" : "Zu laut",
      headline: en ? "Action needed — Clearly audible upstairs" : "Nachjustieren — Oben deutlich hörbar",
      body: en
        ? "Sound energy is carrying past the comfort threshold into the flat above."
        : "Aktuell überträgt sich spürbar zu viel Energie durch die Decke nach oben.",
      tipLabel: en ? "Mixer Tip:" : "Tipp am Mischpult:",
      tipText: ctx.voiceHigh
        ? (en ? "Reduce headset gain noticeably or cut vocal mids (250–1,000 Hz) by 3–4 dB." : "Headset-Gain spürbar reduzieren oder Stimm-Mitten (250–1.000 Hz) um ca. 3–4 dB absenken.")
        : (en ? "Turn master volume down by 2–3 dB now to bring broadband level below the limit." : "Master-Lautstärke jetzt um 2–3 dB absenken, um unter den Richtwert zu kommen.")
    };
  }

  function formatSessionTakeaway(entry, lang) {
    const en = lang === "en";
    const vd = entry.speech_delta_db;
    const margin = entry.ta_limit_dba - entry.laeq;
    if (entry.status === "ok") {
      return en
        ? `Quiet upstairs: voice +${vd.toFixed(1)} dB over room floor, ${margin.toFixed(1)} dB below limit.`
        : `Oben ruhig: Stimme +${vd.toFixed(1)} dB über Ruhebasis, ${margin.toFixed(1)} dB unter Richtwert.`;
    }
    if (entry.status === "moderate") {
      return vd >= 6
        ? (en ? `Voice noticeable (+${vd.toFixed(1)} dB) — try trimming headset gain slightly.` : `Stimme spürbar (+${vd.toFixed(1)} dB) — beim nächsten Mal Headset minimal zurücknehmen.`)
        : (en ? `Overall level close to ceiling (${entry.laeq.toFixed(1)} vs ${entry.ta_limit_dba} dB(A)).` : `Gesamtpegel nah am Richtwert (${entry.laeq.toFixed(1)} vs. ${entry.ta_limit_dba} dB(A)).`);
    }
    return vd >= 10
      ? (en ? `Voice carried upstairs (+${vd.toFixed(1)} dB) — cut headset / 250–1,000 Hz mids.` : `Stimme deutlich hörbar (+${vd.toFixed(1)} dB) — Headset bzw. Mitten 250–1.000 Hz absenken.`)
      : (en ? `Overall level exceeded limit (${entry.laeq.toFixed(1)} > ${entry.ta_limit_dba} dB(A)) — lower master.` : `Gesamtpegel über Richtwert (${entry.laeq.toFixed(1)} > ${entry.ta_limit_dba} dB(A)) — Master absenken.`);
  }

  function generateDemoData(nowSec) {
    const slots = [], rollups = [], scorecard = [], samples2s = [];
    const cats = ["Yoga Session", "Pilates Session", "Fitness Session", "Functional Training", "Mindfulness Session"];
    const baseSpeech = 24.8, baseLaeq = 31.6, minuteNow = Math.floor(nowSec / 60) * 60;

    for (let d = 13; d >= 0; d -= 1) {
      const dayBase = minuteNow - d * 86400;
      const offs = d === 0 ? [-3600, 3600, 10800] : [-14400, -3600, 7200];
      offs.forEach((off, idx) => {
        const start = dayBase + off, end = start + 3600, cat = cats[(d + idx) % cats.length], slotId = `demo-${d}-${idx}`;
        slots.push({ slot_id: slotId, start_ts: start, end_ts: end, category: cat });
        if (start < minuteNow) {
          const status = (d === 1 && idx === 1) ? "elevated" : ((d === 0 && idx === 0) || (d === 3 && idx === 0)) ? "moderate" : "ok";
          const vd = status === "elevated" ? 11.4 : status === "moderate" ? 7.3 : 3.2 + ((d + idx) % 3) * 0.6;
          const laeq = status === "elevated" ? 36.2 : status === "moderate" ? 33.8 : 30.8 + ((d + idx) % 3) * 0.5;
          scorecard.push({
            slot_id: slotId, start_ts: start, end_ts: end, category: cat,
            minute_count: Math.min(60, Math.floor((Math.min(end, minuteNow) - start) / 60)),
            laeq: +laeq.toFixed(1), lafmax: +(status === "elevated" ? 44.1 : status === "moderate" ? 40.4 : 36.2).toFixed(1),
            leq_speech: +(baseSpeech + vd).toFixed(1), pause_laeq: baseLaeq, pause_speech: baseSpeech,
            broadband_delta_db: +(laeq - baseLaeq).toFixed(1), speech_delta_db: +vd.toFixed(1),
            ta_limit_dba: getTaLimit(start), status
          });
        }
      });

      for (let t = dayBase - 18000; t <= Math.min(minuteNow, dayBase + 14400); t += 120) {
        const slot = slots.find((s) => t >= s.start_ts && t < s.end_ts);
        const sc = slot ? scorecard.find((e) => e.slot_id === slot.slot_id) : null;
        const wave = slot ? Math.sin((t - slot.start_ts) / 280) * 1.4 : 0;
        const speech = slot ? baseSpeech + (sc ? sc.speech_delta_db : 4.2) + wave : baseSpeech + 0.4 * Math.sin(t / 180);
        const laeq = slot ? (sc ? sc.laeq : 32.1) + wave * 0.6 : baseLaeq + 0.3 * Math.cos(t / 240);
        rollups.push({ minute_ts: t, laeq: +laeq.toFixed(2), lafmax: +(laeq + (slot ? 4.8 : 2.5)).toFixed(2), leq_speech: +speech.toFixed(2), sample_count: 30 });
      }
    }

    for (let t = nowSec - 7200; t <= nowSec; t += 2) {
      const inSlot = slots.some((s) => t >= s.start_ts && t <= s.end_ts);
      const wave = Math.sin(t / 25) * 1.3 + Math.cos(t / 7) * 0.6;
      const speech = inSlot ? baseSpeech + (t >= nowSec - 1800 ? 4.4 : 7.4) + wave : baseSpeech + 0.5 + wave * 0.4;
      const laeq = inSlot ? 32.2 + wave * 0.7 : baseLaeq + 0.3 + wave * 0.3;
      samples2s.push({ ts: t, laeq: +laeq.toFixed(2), lafmax: +(laeq + (inSlot ? 4.5 : 2.1)).toFixed(2), leq_speech: +speech.toFixed(2) });
    }

    scorecard.sort((a, b) => b.start_ts - a.start_ts);
    return {
      server_ts: nowSec,
      state: { active: true, runtime_state: "CAPTURING", mode: "AUTO", updated_ts: nowSec, next_window_start_ts: minuteNow + 3600, current_window_end_ts: minuteNow + 1800, hardware_floor_dba: 29.5, calibrated: true },
      baseline: { laeq_l90: baseLaeq, speech_l90: baseSpeech, pause_minutes_used: 184 },
      samples_2s: samples2s, rollups_1m: rollups, course_slots: slots, course_scorecard: scorecard
    };
  }

  window.MK_I18N = {
    getStrings, translateCategory, getBerlinHour, getTaLimit, formatTime, formatTimeShort,
    formatHms, formatDayLabel, formatTimeRange, formatStatusLabel, formatWinBadge,
    formatHeroCopy, formatSessionTakeaway, generateDemoData
  };
})();
