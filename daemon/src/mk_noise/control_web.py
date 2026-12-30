"""Localhost-only (127.0.0.1:8765) aiohttp operator control panel and JSON endpoints."""

import json
from typing import Any

from aiohttp import web

from mk_noise.daemon import NoiseMonitorDaemon
from mk_noise.state import OperatorMode

OPERATOR_HTML = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MK Noise Monitor — Local Operator Control</title>
  <style>
    :root {
      --bg: #0f172a;
      --panel: #1e293b;
      --border: #334155;
      --text: #f8fafc;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --green: #22c55e;
      --amber: #f59e0b;
      --red: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
      max-width: 960px;
      margin-inline: auto;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      margin-bottom: 20px;
    }
    h1 { font-size: 1.35rem; margin: 0; }
    .badge {
      padding: 6px 12px;
      border-radius: 999px;
      font-weight: 700;
      font-size: 0.85rem;
      background: var(--border);
    }
    .badge.CAPTURING, .badge.signal-clean { background: rgba(34, 197, 94, 0.2); color: var(--green); border: 1px solid var(--green); }
    .badge.PAUSED_CALL, .badge.STOPPED_MANUAL, .badge.signal-transient { background: rgba(245, 158, 11, 0.2); color: var(--amber); border: 1px solid var(--amber); }
    .badge.RECOVERING_USB { background: rgba(239, 68, 68, 0.2); color: var(--red); border: 1px solid var(--red); }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(205px, 1fr));
      gap: 14px;
      margin-bottom: 18px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
    }
    .card h2 {
      margin: 0 0 8px;
      font-size: 0.82rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
    }
    .metric {
      font-size: 2rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .sub { font-size: 0.82rem; color: var(--muted); margin-top: 6px; }
    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
    }
    button, select, input[type="number"] {
      background: #0b1220;
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 14px;
      font-size: 0.9rem;
    }
    button, select { cursor: pointer; }
    input[type="number"] { width: 255px; max-width: 100%; font-variant-numeric: tabular-nums; }
    input[type="number"]:focus { outline: none; border-color: var(--accent); }
    button:hover { border-color: var(--accent); }
    button.active {
      background: rgba(56, 189, 248, 0.18);
      border-color: var(--accent);
      color: var(--accent);
      font-weight: 600;
    }
    .cal-summary {
      display: flex;
      flex-wrap: wrap;
      gap: 20px;
      margin-bottom: 12px;
      font-size: 0.92rem;
    }
    .cal-summary strong {
      font-variant-numeric: tabular-nums;
      color: var(--accent);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.9rem;
    }
    th, td {
      text-align: left;
      padding: 8px 6px;
      border-bottom: 1px solid var(--border);
    }
    th { color: var(--muted); font-weight: 600; }
    .privacy-note {
      font-size: 0.8rem;
      color: var(--muted);
      margin-top: 18px;
    }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>MK Noise Monitor — Local Control (127.0.0.1)</h1>
      <div class="sub" id="device-summary">Loading hardware state…</div>
    </div>
    <span class="badge" id="state-badge">INIT</span>
  </header>

  <section class="grid">
    <div class="card">
      <h2>Broadband LAeq (2s)</h2>
      <div class="metric" id="m-laeq">--.- dB(A)</div>
      <div class="sub" id="m-cal">Uncalibrated</div>
    </div>
    <div class="card">
      <h2>Fast Peak LAFmax (125 ms)</h2>
      <div class="metric" id="m-lafmax">--.- dB(A)</div>
      <div class="sub" id="m-crest">Crest (LAFmax - LAeq): --.- dB</div>
      <div class="sub" id="m-ts">Waiting for active capture</div>
    </div>
    <div class="card">
      <h2>Speech Band (200–1,000 Hz)</h2>
      <div class="metric" id="m-speech">--.- dB</div>
      <div class="sub" id="m-upload">Queue: 0 pending</div>
    </div>
    <div class="card">
      <h2>High Band (1.6–8 kHz)</h2>
      <div class="metric" id="m-high">--.- dB</div>
      <div style="margin-top: 8px;">
        <span class="badge" id="signal-badge">Waiting for Signal</span>
      </div>
      <div class="sub" id="m-filtered-today">Filtered today: 0 local transient frames</div>
    </div>
  </section>

  <section class="card" style="margin-bottom: 18px;">
    <h2>Quick Calibration</h2>
    <div class="cal-summary">
      <div>Calibration Offset: <strong id="cal-offset-val">+0.00 dB</strong></div>
      <div>10s Steady LAeq: <strong id="cal-steady-val">--.- dB(A)</strong></div>
    </div>
    <div class="controls" style="margin-bottom: 10px;">
      <input
        type="number"
        step="0.1"
        id="input-ref-dba"
        placeholder="Phone reference dB(A) (e.g. 30.3 or 35.5)"
      >
      <button id="btn-match-phone" onclick="calibrateReference()">Match Phone Reading</button>
    </div>
    <div class="controls">
      <input
        type="number"
        step="0.1"
        id="input-offset-db"
        placeholder="Manual Offset (dB)"
      >
      <button id="btn-set-offset" onclick="calibrateOffset()">Set Offset</button>
    </div>
    <div class="sub" id="cal-feedback">Compare against OpeNoise or NoiseCapture beside the Yeti X capsule during a steady pause or class.</div>
  </section>

  <section class="card" style="margin-bottom: 18px;">
    <h2>Operator Mode &amp; Microphone Selection</h2>
    <div class="controls" style="margin-bottom: 12px;">
      <button id="btn-auto" onclick="setMode('AUTO')">Auto Schedule</button>
      <button id="btn-on" onclick="setMode('MANUAL_ON')">Force ON</button>
      <button id="btn-off" onclick="setMode('MANUAL_OFF')">Force OFF</button>
      <button id="btn-sync" onclick="syncSchedule()">Sync Schedule Now</button>
    </div>
    <div class="controls">
      <label for="mic-select" class="sub" style="margin:0;">Microphone:</label>
      <select id="mic-select" onchange="changeDevice(this.value)">
        <option value="auto">Auto (Blue Yeti X 24-bit)</option>
      </select>
    </div>
  </section>

  <section class="grid">
    <div class="card">
      <h2>Capture Windows (Merged ±15m)</h2>
      <table>
        <thead><tr><th>Start</th><th>End</th><th>Courses</th></tr></thead>
        <tbody id="windows-body"><tr><td colspan="3" class="sub">No windows synced yet</td></tr></tbody>
      </table>
    </div>
    <div class="card">
      <h2>Today's Courses (Local Private View)</h2>
      <table>
        <thead><tr><th>Time</th><th>Private Title</th><th>Public Label</th></tr></thead>
        <tbody id="courses-body"><tr><td colspan="3" class="sub">No courses today</td></tr></tbody>
      </table>
    </div>
  </section>

  <div class="privacy-note">
    § 201 StGB volatile DSP: raw PCM bytes are zeroed in RAM immediately after 2-second scalar extraction. Private titles remain exclusively on 127.0.0.1.
  </div>

  <script>
    let lastSelectSig = '';
    async function refresh() {
      try {
        const res = await fetch('/local/status');
        const st = await res.json();
        const badge = document.getElementById('state-badge');
        badge.textContent = st.runtime_state + ' (Public: ' + st.public_runtime_state + ')';
        badge.className = 'badge ' + st.runtime_state;

        const dev = st.active_device;
        document.getElementById('device-summary').textContent = dev
          ? `Active: ${dev.card_name} [${dev.alsa_device}, ${dev.native_format}, ${dev.sample_rate} Hz]`
          : `Selected: ${st.selected_device} (not connected)`;

        if (st.latest_frame) {
          document.getElementById('m-laeq').textContent = st.latest_frame.laeq.toFixed(1) + ' dB(A)';
          document.getElementById('m-lafmax').textContent = st.latest_frame.lafmax.toFixed(1) + ' dB(A)';
          document.getElementById('m-speech').textContent = st.latest_frame.leq_speech.toFixed(1) + ' dB';
          const highVal = typeof st.latest_frame.leq_high === 'number' ? st.latest_frame.leq_high : 0.0;
          const crestVal = typeof st.latest_frame.crest_db === 'number'
            ? st.latest_frame.crest_db
            : (st.latest_frame.lafmax - st.latest_frame.laeq);
          document.getElementById('m-high').textContent = highVal.toFixed(1) + ' dB';
          document.getElementById('m-crest').textContent =
            `Crest (LAFmax - LAeq): ${crestVal >= 0 ? '+' : ''}${crestVal.toFixed(1)} dB`;
          document.getElementById('m-ts').textContent = 'Frame @ ' + new Date(st.latest_frame.ts * 1000).toLocaleTimeString();

          const sigBadge = document.getElementById('signal-badge');
          if (st.latest_frame.is_local_transient) {
            sigBadge.textContent = 'Local Room Sound Filtered';
            sigBadge.className = 'badge signal-transient';
          } else {
            sigBadge.textContent = 'Floor Signal (Clean)';
            sigBadge.className = 'badge signal-clean';
          }
        }
        const filteredToday = typeof st.transients_filtered_today === 'number' ? st.transients_filtered_today : 0;
        document.getElementById('m-filtered-today').textContent =
          `Filtered today: ${filteredToday} local transient frames`;

        const offSign = st.calibration_offset_db >= 0 ? '+' : '';
        document.getElementById('cal-offset-val').textContent =
          `${offSign}${st.calibration_offset_db.toFixed(2)} dB`;
        document.getElementById('cal-steady-val').textContent =
          typeof st.recent_10s_clean_laeq === 'number'
            ? `${st.recent_10s_clean_laeq.toFixed(2)} dB(A)`
            : 'Waiting for clean frame…';
        document.getElementById('m-cal').textContent = st.calibrated
          ? `Calibrated (offset ${offSign}${st.calibration_offset_db.toFixed(2)} dB, floor ${st.hardware_floor_dba.toFixed(1)} dB)`
          : `Uncalibrated (offset ${offSign}${st.calibration_offset_db.toFixed(2)} dB)`;

        const q = st.pending_uploads;
        document.getElementById('m-upload').textContent =
          `Pending: ${q.samples_2s} (2s), ${q.rollups_1m} (1m)` + (st.last_upload_error ? ` · Err: ${st.last_upload_error}` : '');

        document.getElementById('btn-auto').className = st.mode === 'AUTO' ? 'active' : '';
        document.getElementById('btn-on').className = st.mode === 'MANUAL_ON' ? 'active' : '';
        document.getElementById('btn-off').className = st.mode === 'MANUAL_OFF' ? 'active' : '';
        document.getElementById('btn-sync').textContent = st.sync_in_progress ? 'Syncing…' : 'Sync Schedule Now';

        const opts = [{val: 'auto', label: 'Auto (Yeti X hw:CARD=X,DEV=0)'}];
        for (const d of st.available_devices) {
          opts.push({val: d.alsa_device, label: `${d.card_name} (${d.alsa_device} · ${d.native_format})`});
        }
        const sig = JSON.stringify(opts) + '|' + st.selected_device;
        if (sig !== lastSelectSig) {
          lastSelectSig = sig;
          const sel = document.getElementById('mic-select');
          sel.innerHTML = '';
          for (const o of opts) {
            const el = document.createElement('option');
            el.value = o.val;
            el.textContent = o.label;
            if (o.val === st.selected_device) el.selected = true;
            sel.appendChild(el);
          }
        }

        const wb = document.getElementById('windows-body');
        wb.innerHTML = st.today_windows.length
          ? st.today_windows.map(w => `<tr><td>${w.start_berlin}</td><td>${w.end_berlin}</td><td>${w.slot_count}</td></tr>`).join('')
          : '<tr><td colspan="3" class="sub">No capture windows scheduled</td></tr>';

        const cb = document.getElementById('courses-body');
        cb.innerHTML = st.today_courses.length
          ? st.today_courses.map(c => `<tr><td>${c.time_berlin}</td><td>${escapeHtml(c.raw_title)}</td><td>${escapeHtml(c.public_category)}</td></tr>`).join('')
          : '<tr><td colspan="3" class="sub">No courses scheduled today</td></tr>';
      } catch (e) {}
    }
    function escapeHtml(s) {
      return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    async function setMode(mode) {
      await fetch('/local/mode', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({mode})});
      await refresh();
    }
    async function changeDevice(device) {
      await fetch('/local/device', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({device})});
      await refresh();
    }
    async function syncSchedule() {
      document.getElementById('btn-sync').textContent = 'Syncing…';
      await fetch('/local/sync-schedule', {method: 'POST'});
      await refresh();
    }
    async function submitCalibration(payload) {
      const fb = document.getElementById('cal-feedback');
      try {
        const res = await fetch('/local/calibrate', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(payload),
        });
        const body = await res.json();
        if (!res.ok || !body.ok) {
          fb.textContent = 'Calibration error: ' + (body.error || res.statusText);
          fb.style.color = 'var(--amber)';
          return;
        }
        const off = body.status.calibration_offset_db;
        fb.textContent = `Saved calibration offset ${off >= 0 ? '+' : ''}${off.toFixed(2)} dB (calibrated = true).`;
        fb.style.color = 'var(--green)';
        await refresh();
      } catch (err) {
        fb.textContent = 'Calibration request failed: ' + err;
        fb.style.color = 'var(--red)';
      }
    }
    async function calibrateReference() {
      const val = parseFloat(document.getElementById('input-ref-dba').value);
      if (Number.isNaN(val)) {
        const fb = document.getElementById('cal-feedback');
        fb.textContent = 'Enter a numeric phone reference dB(A) value first.';
        fb.style.color = 'var(--amber)';
        return;
      }
      await submitCalibration({reference_dba: val});
    }
    async function calibrateOffset() {
      const val = parseFloat(document.getElementById('input-offset-db').value);
      if (Number.isNaN(val)) {
        const fb = document.getElementById('cal-feedback');
        fb.textContent = 'Enter a numeric manual offset (dB) first.';
        fb.style.color = 'var(--amber)';
        return;
      }
      await submitCalibration({offset_db: val});
    }
    refresh();
    setInterval(refresh, 2000);
  </script>
</body>
</html>
"""


async def _parse_json_object(request: web.Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except (json.JSONDecodeError, ValueError) as exc:
        raise web.HTTPBadRequest(
            text=json.dumps({"ok": False, "error": f"Invalid JSON body: {exc}"}),
            content_type="application/json",
        ) from exc
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(
            text=json.dumps({"ok": False, "error": "JSON body must be an object"}),
            content_type="application/json",
        )
    return body


def create_control_app(daemon: NoiseMonitorDaemon) -> web.Application:
    app = web.Application()

    async def handle_index(_request: web.Request) -> web.Response:
        return web.Response(text=OPERATOR_HTML, content_type="text/html", charset="utf-8")

    async def handle_status(_request: web.Request) -> web.Response:
        return web.json_response(daemon.status_dict())

    async def handle_mode(request: web.Request) -> web.Response:
        body = await _parse_json_object(request)
        raw_mode = str(body.get("mode", "")).strip().upper()
        try:
            mode = OperatorMode(raw_mode)
        except ValueError as exc:
            raise web.HTTPBadRequest(
                text=json.dumps(
                    {"ok": False, "error": "mode must be AUTO, MANUAL_ON, or MANUAL_OFF"}
                ),
                content_type="application/json",
            ) from exc
        status = await daemon.set_mode(mode)
        return web.json_response({"ok": True, "status": status})

    async def handle_device(request: web.Request) -> web.Response:
        body = await _parse_json_object(request)
        raw_device = str(body.get("device", "")).strip()
        if not raw_device:
            raise web.HTTPBadRequest(
                text=json.dumps({"ok": False, "error": "device must be non-empty"}),
                content_type="application/json",
            )
        status = await daemon.set_device(raw_device)
        return web.json_response({"ok": True, "status": status})

    async def handle_sync_schedule(_request: web.Request) -> web.Response:
        try:
            count = await daemon.sync_schedule(days=7)
            return web.json_response(
                {"ok": True, "synced_courses": count, "status": daemon.status_dict()}
            )
        except Exception as exc:
            return web.json_response(
                {"ok": False, "error": str(exc), "status": daemon.status_dict()},
                status=500,
            )

    async def handle_reload_config(_request: web.Request) -> web.Response:
        status = await daemon.reload_config()
        return web.json_response({"ok": True, "status": status})

    async def handle_calibrate(request: web.Request) -> web.Response:
        body = await _parse_json_object(request)
        raw_ref = body.get("reference_dba")
        raw_off = body.get("offset_db")
        try:
            ref_val = float(raw_ref) if raw_ref is not None else None
            off_val = float(raw_off) if raw_off is not None else None
            status = await daemon.quick_calibrate(
                reference_dba=ref_val,
                explicit_offset_db=off_val,
            )
        except (TypeError, ValueError) as exc:
            raise web.HTTPBadRequest(
                text=json.dumps(
                    {"ok": False, "error": str(exc), "status": daemon.status_dict()}
                ),
                content_type="application/json",
            ) from exc
        return web.json_response(
            {
                "ok": True,
                "calibrated": status["calibrated"],
                "calibration_offset_db": status["calibration_offset_db"],
                "status": status,
            }
        )

    app.router.add_get("/", handle_index)
    app.router.add_get("/local/status", handle_status)
    app.router.add_post("/local/mode", handle_mode)
    app.router.add_post("/local/device", handle_device)
    app.router.add_post("/local/sync-schedule", handle_sync_schedule)
    app.router.add_post("/local/reload-config", handle_reload_config)
    app.router.add_post("/local/calibrate", handle_calibrate)
    return app


async def start_control_server(
    daemon: NoiseMonitorDaemon,
    host: str = "127.0.0.1",
    port: int | None = None,
) -> web.AppRunner:
    if host != "127.0.0.1":
        raise ValueError("Local operator control UI must bind strictly to 127.0.0.1")
    bind_port = daemon.config.control_port if port is None else int(port)
    app = create_control_app(daemon)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, host="127.0.0.1", port=bind_port)
    await site.start()
    return runner
