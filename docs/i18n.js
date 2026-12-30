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
    "chip-music-label": ["Wirksamer Pegel:", "Effective Level:"],
    "kt-heading": ["TA Lärm Zuschläge (Anhang A.2.5.2)", "TA Lärm Surcharges (Annex A.2.5.2)"],
    "kt-music-title": ["Hörbare Musik / Rhythmus (+3 dB)", "Distinguishable Music / Beat (+3 dB)"],
    "kt-music-sub": ["TA Lärm A.2.5.2 — mäßige Ton-/Informationshaltigkeit", "TA Lärm A.2.5.2 — moderate tonal/informational content"],
    "kt-voice-title": ["Verständliche Trainer-Stimme / Headset (+6 dB)", "Distinguishable Coach Voice / Headset (+6 dB)"],
    "kt-voice-sub": ["TA Lärm A.2.5.2 — starke Informationshaltigkeit (Sprache)", "TA Lärm A.2.5.2 — strong informational content (speech)"],
    "kt-legal-title": ["Warum gelten diese Zuschläge rechtlich?", "Why do these surcharges apply legally?"],
    "kt-legal-body": [
      "Nach TA Lärm Nr. 6.2 liegt der Innenraum-Richtwert tagsüber bei 35 dB(A) (nachts 25 dB(A)) für den Beurteilungspegel (Lr). Weil das menschliche Gehirn erkennbare Musik (+3 dB) und vor allem verständliche Mikrofon-/Trainer-Stimmen (+6 dB) unwillkürlich mitverfolgt, schreibt TA Lärm Anhang A.2.5.2 einen nicht-kumulativen Zuschlag von +3 dB bzw. maximal +6 dB vor — jedoch nur in Zeitabschnitten, in denen Musik oder Stimme tatsächlich über den stillen Raum-Ruhepegel hinausragen. Praktischer Vorteil fürs Studio: Wird das Headset so eingepegelt, dass oben keine Sprache mehr heraushörbar ist, entfällt der +6-dB-Stimmzuschlag sofort. (Hinweis: Offizielle TA-Lärm-Messungen mitteln Lr über 16 Std. tags / lauteste Nachtstunde; hier wird der Live-Kurspegel zur direkten Mischpult-Orientierung gezeigt.)",
      "Under TA Lärm No. 6.2, the indoor guideline limit is 35 dB(A) during the day (25 dB(A) at night) for the assessment level (Lr). Because the human brain involuntarily tracks recognizable music (+3 dB) and especially intelligible microphone/coach speech (+6 dB), TA Lärm Annex A.2.5.2 mandates a non-cumulative surcharge of +3 dB or up to +6 dB — applied only during intervals when music or speech actually rises above the quiet room baseline. Practical benefit for the studio: once the headset is adjusted so speech is no longer intelligible upstairs, the +6 dB voice surcharge drops away immediately. (Note: Official TA Lärm assessments average Lr over 16 h day / loudest night hour; this dashboard shows live class levels for direct mixer guidance.)"
    ],
    "report-heading": ["Kurs-Rückblick: Was klappt gut, wo nachjustieren?", "Session Review: What works well, where to adjust?"],
    "report-tab-1d": ["Heute", "Today"],
    "report-tab-7d": ["Letzte 7 Tage", "Last 7 Days"],
    "report-tab-14d": ["14 Tage", "14 Days"],
    "upcoming-heading": ["Nächste Messfenster:", "Next Windows:"],
    "timeline-heading": ["Zeitverlauf: Raumpegel & wirksamer TA-Lärm-Pegel in dB(A)", "Timeline: Room Level & Effective TA Lärm Level in dB(A)"],
    "timeline-subtitle": [
      "Gemessener Rohpegel, wirksamer Beurteilungspegel inkl. aktivem Zuschlag und 35 dB(A) Tag-Grenzwert (nachts 25 dB(A))",
      "Measured raw level, effective assessment level incl. active surcharge, and 35 dB(A) day limit (25 dB(A) night)"
    ],
    "reset-zoom-btn": ["Zoom zurücksetzen", "Reset zoom"],
    "tab-live": ["Live (2 Std.)", "Live (2h)"],
    "tab-today": ["Heute", "Today"],
    "tab-7d": ["7 Tage", "7 Days"],
    "tab-14d": ["14 Tage", "14 Days"],
    "leg-main-eff": ["Wirksamer Pegel (inkl. Zuschlag)", "Effective Level (incl. surcharge)"],
    "leg-main-raw": ["Gemessener Rohpegel LAeq", "Measured Raw LAeq"],
    "leg-main-ta": ["TA Lärm Grenzwert (35 / 25 dB(A))", "TA Lärm Limit (35 / 25 dB(A))"],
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

  function formatKtPill(musicOn, voiceOn, lang) {
    const en = lang === "en";
    if (voiceOn) {
      return en
        ? "Max +6 dB active (legal K_T cap, non-cumulative)"
        : "Max. +6 dB aktiv (gesetzl. Obergrenze K_T, nicht kumulativ)";
    }
    if (musicOn) return en ? "+3 dB active" : "+3 dB aktiv";
    return en ? "0 dB (raw level only)" : "0 dB (nur Rohpegel)";
  }

  function formatMainBaseLegend(baseLaeq, lang) {
    const val = baseLaeq.toFixed(1);
    return lang === "en" ? `Quiet base (${val} dB(A))` : `Ruhepegel (${val} dB(A))`;
  }

  function formatMixerDbaReadout(liveWin, evalRes, taLimit, baseLaeq, lang) {
    const en = lang === "en";
    const lim = taLimit.toFixed(1);
    const base = baseLaeq.toFixed(1);
    if (!liveWin || !evalRes) {
      return en
        ? `Standby · Limit ${lim} dB(A) · Quiet base ${base} dB(A)`
        : `Ruhemodus · Grenzwert ${lim} dB(A) · Ruhebasis ${base} dB(A)`;
    }
    const eff = evalRes.effectiveLr.toFixed(1);
    const raw = liveWin.laeq.toFixed(1);
    if (evalRes.appliedKt > 0) {
      const kt = evalRes.appliedKt.toFixed(0);
      return en
        ? `Effective level: ${eff} dB(A) (Raw ${raw} dB(A) + ${kt} dB surcharge) · Limit ${lim} dB(A) · Quiet base ${base} dB(A)`
        : `Wirksamer Pegel: ${eff} dB(A) (Roh ${raw} dB(A) + ${kt} dB Zuschlag) · Grenzwert ${lim} dB(A) · Ruhebasis ${base} dB(A)`;
    }
    return en
      ? `Effective level: ${eff} dB(A) (no surcharge) · Limit ${lim} dB(A) · Quiet base ${base} dB(A)`
      : `Wirksamer Pegel: ${eff} dB(A) (kein Zuschlag) · Grenzwert ${lim} dB(A) · Ruhebasis ${base} dB(A)`;
  }

  function formatMainCursorReadout(info, lang) {
    const en = lang === "en";
    const time = formatTime(info.ts, lang);
    const slotPart = info.slot ? " · " + translateCategory(info.slot.category, lang) : "";
    const raw = info.rawLaeq.toFixed(1);
    const eff = info.effectiveLr.toFixed(1);
    const lim = info.taLimit.toFixed(1);
    const base = info.baseLaeq.toFixed(1);
    if (info.appliedKt > 0) {
      const kt = info.appliedKt.toFixed(0);
      return en
        ? `${time}${slotPart} · Raw ${raw} dB(A) + ${kt} dB surcharge = ${eff} dB(A) (Limit ${lim} dB(A) · Quiet base ${base} dB(A))`
        : `${time}${slotPart} · Rohpegel ${raw} dB(A) + ${kt} dB Zuschlag = ${eff} dB(A) (Grenzwert ${lim} dB(A) · Ruhepegel ${base} dB(A))`;
    }
    const cmp = info.rawLaeq > info.taLimit ? (en ? "above" : "über") : (en ? "under" : "unter");
    return en
      ? `${time}${slotPart} · ${raw} dB(A) (no surcharge · ${cmp} ${lim} dB(A) limit · Quiet base ${base} dB(A))`
      : `${time}${slotPart} · ${raw} dB(A) (kein Zuschlag · ${cmp} ${lim} dB(A) Grenzwert · Ruhepegel ${base} dB(A))`;
  }

  function formatWinBadge(okCount, totalCount, lang) {
    if (!totalCount) return lang === "en" ? "No sessions yet" : "Noch keine Kurse";
    return lang === "en"
      ? `${okCount} of ${totalCount} sessions within 35 dB(A)`
      : `${okCount} von ${totalCount} Kursen unter 35 dB(A)`;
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
        headline: en ? "All good — Safely under 35 dB(A)" : "Alles gut — Sicher unter 35 dB(A)",
        body: en
          ? "Effective assessment level sits comfortably below the TA Lärm limit. Keep current mixer and headset settings."
          : "Der wirksame Beurteilungspegel liegt entspannt unter dem TA-Lärm-Richtwert. Aktuelle Einstellung am Mischpult einfach beibehalten.",
        tipLabel: "", tipText: ""
      };
    }
    if (kind === "amber") {
      return {
        badge: en ? "Noticeable" : "Spürbar",
        headline: en ? "Getting close to the TA Lärm limit" : "Pegel rückt nah an den TA-Lärm-Grenzwert",
        body: en
          ? "Effective level or voice energy is in the caution band. A small trim keeps the floor above quiet."
          : "Wirksamer Pegel oder Stimmanteil liegen im gelben Bereich. Eine kleine Korrektur hält die Wohnung darüber ruhig.",
        tipLabel: en ? "Mixer Tip:" : "Tipp am Mischpult:",
        tipText: ctx.voiceHigh
          ? (en ? "Turn headset gain down by ~1–2 dB or trim 250–1,000 Hz slightly so the +6 dB speech surcharge drops." : "Headset-Gain ca. 1–2 dB zurücknehmen oder Stimm-Mitten (250–1.000 Hz) leicht absenken.")
          : (en ? "Lower master output slightly so the effective level stays safely below the threshold." : "Master-Pegel minimal zurücknehmen, damit der Raum sicher unter dem Richtwert bleibt.")
      };
    }
    return {
      badge: en ? "Too Loud" : "Zu laut",
      headline: en ? "Action needed — Above TA Lärm threshold" : "Nachjustieren — Über TA-Lärm-Grenzwert",
      body: en
        ? "Effective assessment level exceeds the indoor threshold for the flat above."
        : "Der wirksame Beurteilungspegel überschreitet aktuell den Richtwert für die Wohnung darüber.",
      tipLabel: en ? "Mixer Tip:" : "Tipp am Mischpult:",
      tipText: ctx.voiceHigh
        ? (en ? "Reduce headset gain noticeably or cut vocal mids (250–1,000 Hz) by 3–4 dB so voice is no longer intelligible upstairs." : "Headset-Gain spürbar reduzieren oder Stimm-Mitten (250–1.000 Hz) um ca. 3–4 dB absenken, damit oben keine Sprache mehr durchdringt.")
        : (en ? "Turn master volume down by 2–3 dB now to bring effective level back below the limit." : "Master-Lautstärke jetzt um 2–3 dB absenken, um wieder unter den Richtwert zu kommen.")
    };
  }

  function formatSessionTakeaway(entry, lang) {
    const en = lang === "en";
    const raw = entry.laeq.toFixed(1);
    const eff = entry.effectiveLr.toFixed(1);
    const limit = entry.ta_limit_dba.toFixed(0);
    const kt = entry.appliedKt.toFixed(0);
    const vd = entry.speechDelta;

    if (entry.appliedKt > 0) {
      const reason = entry.voiceKt >= entry.musicKt && entry.voiceKt > 0
        ? (en ? "voice surcharge" : "Stimm-Zuschlag")
        : (en ? "music surcharge" : "Musik-Zuschlag");
      if (entry.status === "elevated") {
        return en
          ? `Raw ${raw} dB(A) + ${kt} dB ${reason} = ${eff} dB(A) (above ${limit} dB(A) limit)`
          : `Rohpegel ${raw} dB(A) + ${kt} dB ${reason} = ${eff} dB(A) (über ${limit} dB(A) Richtwert)`;
      }
      return en
        ? `Raw ${raw} dB(A) + ${kt} dB ${reason} = ${eff} dB(A) — close to ${limit} dB(A) limit`
        : `Rohpegel ${raw} dB(A) + ${kt} dB ${reason} = ${eff} dB(A) — nah am ${limit} dB(A) Richtwert`;
    }

    if (entry.status === "ok") {
      return en
        ? `${raw} dB(A) (no surcharge) — safely under ${limit} dB(A), quiet upstairs`
        : `${raw} dB(A) (kein Zuschlag) — sicher unter ${limit} dB(A), oben ruhig geblieben`;
    }
    if (entry.status === "moderate") {
      return en
        ? `${raw} dB(A) (no surcharge) — close to ${limit} dB(A) limit (voice +${vd.toFixed(1)} dB)`
        : `${raw} dB(A) (kein Zuschlag) — nah am ${limit} dB(A) Richtwert (Stimme +${vd.toFixed(1)} dB)`;
    }
    return en
      ? `${raw} dB(A) (no surcharge) — above ${limit} dB(A) limit`
      : `${raw} dB(A) (kein Zuschlag) — über ${limit} dB(A) Richtwert`;
  }

  function generateDemoData(nowSec) {
    const slots = [], rollups = [], scorecard = [], samples2s = [];
    const baseLaeq = 30.3, baseSpeech = 27.7, minuteNow = Math.floor(nowSec / 60) * 60;

    const todayTemplates = [
      { startOff: -14400, endOff: -10800, cat: "Yoga Session", laeq: 30.8, vd: 1.5, lafmax: 34.4 },
      { startOff: -7200, endOff: -3600, cat: "Pilates Session", laeq: 33.2, vd: 4.5, lafmax: 39.2 },
      { startOff: -2400, endOff: 1200, cat: "Fitness Session", laeq: 34.6, vd: 11.5, lafmax: 42.8 },
      { startOff: 3600, endOff: 7200, cat: "Mindfulness Session", laeq: 30.7, vd: 1.4, lafmax: 34.0 }
    ];

    const pastTemplates = [
      { cat: "Yoga Session", laeq: 30.8, vd: 1.5, lafmax: 34.2 },
      { cat: "Pilates Session", laeq: 31.8, vd: 4.5, lafmax: 37.8 },
      { cat: "Functional Training", laeq: 34.6, vd: 11.5, lafmax: 43.1 }
    ];

    for (let d = 13; d >= 0; d -= 1) {
      const dayBase = minuteNow - d * 86400;
      const daySpecs = d === 0
        ? todayTemplates
        : [-14400, -3600, 7200].map((off, idx) => {
          const tpl = pastTemplates[(d + idx) % pastTemplates.length];
          return { startOff: off, endOff: off + 3600, cat: tpl.cat, laeq: tpl.laeq, vd: tpl.vd, lafmax: tpl.lafmax };
        });

      daySpecs.forEach((sp, idx) => {
        const start = dayBase + sp.startOff, end = dayBase + sp.endOff, slotId = `demo-${d}-${idx}`;
        slots.push({ slot_id: slotId, start_ts: start, end_ts: end, category: sp.cat });
        if (start < minuteNow) {
          scorecard.push({
            slot_id: slotId, start_ts: start, end_ts: end, category: sp.cat,
            minute_count: Math.min(60, Math.floor((Math.min(end, minuteNow) - start) / 60)),
            laeq: +sp.laeq.toFixed(1), lafmax: +sp.lafmax.toFixed(1),
            leq_speech: +(baseSpeech + sp.vd).toFixed(1), pause_laeq: baseLaeq, pause_speech: baseSpeech,
            broadband_delta_db: +(sp.laeq - baseLaeq).toFixed(1), speech_delta_db: +sp.vd.toFixed(1),
            ta_limit_dba: getTaLimit(start), status: "ok"
          });
        }
      });

      const dayStop = Math.min(minuteNow, dayBase + 14400);
      for (let t = dayBase - 18000; t <= dayStop; t += 120) {
        const slot = slots.find((s) => t >= s.start_ts && t < s.end_ts);
        const sc = slot ? scorecard.find((e) => e.slot_id === slot.slot_id) : null;
        const wave = slot ? Math.sin((t - slot.start_ts) / 280) * 0.45 : 0;
        const speech = slot ? baseSpeech + (sc ? sc.speech_delta_db : 1.5) + wave : baseSpeech + 0.3 * Math.sin(t / 180);
        const laeq = slot ? (sc ? sc.laeq : 30.8) + wave * 0.5 : baseLaeq + 0.25 * Math.cos(t / 240);
        rollups.push({ minute_ts: t, laeq: +laeq.toFixed(2), lafmax: +(laeq + (slot ? 4.5 : 2.1)).toFixed(2), leq_speech: +speech.toFixed(2), sample_count: 30 });
      }
    }

    for (let t = nowSec - 7200; t <= nowSec; t += 2) {
      const slot = slots.find((s) => t >= s.start_ts && t <= s.end_ts);
      const sc = slot ? scorecard.find((e) => e.slot_id === slot.slot_id) : null;
      const wave = Math.sin(t / 28) * 0.35 + Math.cos(t / 9) * 0.2;
      const speech = sc ? baseSpeech + sc.speech_delta_db + wave : baseSpeech + 0.2 + wave * 0.3;
      const laeq = sc ? sc.laeq + wave * 0.4 : baseLaeq + 0.15 + wave * 0.25;
      samples2s.push({ ts: t, laeq: +laeq.toFixed(2), lafmax: +(laeq + (sc ? 4.4 : 1.9)).toFixed(2), leq_speech: +speech.toFixed(2) });
    }

    scorecard.sort((a, b) => b.start_ts - a.start_ts);
    return {
      server_ts: nowSec,
      state: { active: true, runtime_state: "CAPTURING", mode: "AUTO", updated_ts: nowSec, next_window_start_ts: minuteNow + 3600, current_window_end_ts: minuteNow + 1200, hardware_floor_dba: 29.5, calibrated: true },
      baseline: { laeq_l90: baseLaeq, speech_l90: baseSpeech, pause_minutes_used: 184 },
      samples_2s: samples2s, rollups_1m: rollups, course_slots: slots, course_scorecard: scorecard
    };
  }

  window.MK_I18N = {
    getStrings, translateCategory, getBerlinHour, getTaLimit, formatTime, formatTimeShort,
    formatHms, formatDayLabel, formatTimeRange, formatStatusLabel, formatKtPill,
    formatMainBaseLegend, formatMixerDbaReadout, formatMainCursorReadout, formatWinBadge,
    formatHeroCopy, formatSessionTakeaway, generateDemoData
  };
})();
