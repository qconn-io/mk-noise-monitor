import csv
import datetime
import json
from pathlib import Path
from typing import Any

from aiohttp import web
import pytest

from mk_noise.control_web import create_control_app, start_control_server
from mk_noise.daemon import NoiseMonitorDaemon
from mk_noise.dsp import FrameMetrics
from mk_noise.schedule import (
    ALLOWED_PUBLIC_CATEGORIES,
    BERLIN_TZ,
    PrivateCourseSlot,
    anonymize_category,
    compute_capture_windows,
    evaluate_schedule_window,
    parse_card_entry,
    to_public_course_slot,
)
from mk_noise.state import OperatorMode, RuntimeState
from mk_noise.storage import (
    DaemonConfig,
    LocalStore,
    export_private_csv,
    load_config,
    save_config,
)
from mk_noise.uploader import (
    BatchUploader,
    build_ingest_payload,
    build_public_state_snapshot,
)


@pytest.mark.parametrize(
    ("raw_cat", "raw_title", "expected"),
    [
        ("Pilates", "infrared power pilates with Maja", "Pilates Session"),
        ("Yoga", "Vinyasa Flow @ Downtown Studio Hauptstrasse", "Yoga Session"),
        ("Functional", "HIIT Circuit", "Functional Training"),
        ("General", "Morning Bootcamp Intensive", "Functional Training"),
        ("Wellness", "Candlelight Soundbath & Breathwork", "Mindfulness Session"),
        ("Meditation", "Guided Breath", "Mindfulness Session"),
        ("Fitness", "infrared lift & sculpt | house beats", "Fitness Session"),
        ("Other", "Evening Dance Sculpt", "Fitness Session"),
        ("Pilates", "Yoga Fusion Sculpt", "Pilates Session"),
        ("Unknown Category", "Special Event Downtown", "Scheduled Session"),
    ],
)
def test_strict_category_anonymizer(raw_cat: str, raw_title: str, expected: str) -> None:
    result = anonymize_category(raw_cat, raw_title)
    assert result == expected
    assert result in ALLOWED_PUBLIC_CATEGORIES


def test_card_parser_and_zero_identifier_leak_across_wire() -> None:
    card_text = (
        "infrared lift & sculpt | house beats @ downtown-venue Hauptstrasse\n\n"
        "14:00 - 14:45\n\n"
        "Innenstadt\n"
        "Ella K.\n"
        "Fitness\n"
        "Classic\n"
        "Premium\n"
        "Max\n"
        "Weiter"
    )
    private_slot = parse_card_entry(
        date_str="2026-12-30",
        raw_title="infrared lift & sculpt | house beats @ downtown-venue Hauptstrasse",
        card_text=card_text,
    )
    assert private_slot is not None
    assert private_slot.raw_category == "Fitness"
    assert private_slot.public_category == "Fitness Session"

    public_slot = to_public_course_slot(private_slot)
    snap = build_public_state_snapshot(
        runtime_state=RuntimeState.PAUSED_CALL,
        mode=OperatorMode.AUTO,
        config=DaemonConfig(),
        current_window_end_ts=private_slot.end_ts + 900,
        next_window_start_ts=None,
        now_ts=private_slot.start_ts,
    )
    wire = build_ingest_payload(
        state=snap,
        samples_2s=[FrameMetrics(ts=private_slot.start_ts, laeq=36.2, lafmax=41.0, leq_speech=33.1)],
        rollups_1m=[],
        course_slots=[public_slot],
    )
    serialized = json.dumps(wire).lower()
    for forbidden in ("downtown-venue", "hauptstrasse", "infrared", "ella", "innenstadt", "house beats", "paused_call"):
        assert forbidden not in serialized
    assert wire["state"]["runtime_state"] == "PAUSED_LOCAL"
    assert wire["course_slots"][0]["category"] == "Fitness Session"


def test_compute_capture_windows_merges_60m_gaps() -> None:
    base = int(datetime.datetime(2026, 12, 30, 0, 0, tzinfo=BERLIN_TZ).timestamp())
    slots = [
        PrivateCourseSlot("s1", "2026-12-30", base + 14 * 3600, base + 14 * 3600 + 2700, "A", "Fitness", "Fitness Session"),
        PrivateCourseSlot("s2", "2026-12-30", base + 16 * 3600, base + 16 * 3600 + 2700, "B", "Pilates", "Pilates Session"),
        PrivateCourseSlot("s3", "2026-12-30", base + 17 * 3600, base + 17 * 3600 + 2700, "C", "Fitness", "Fitness Session"),
    ]
    windows = compute_capture_windows(slots, pre_pad_sec=900, post_pad_sec=900, merge_gap_sec=3600)
    assert len(windows) == 2

    # Window 1: 13:45 - 15:00
    assert windows[0].start_ts == base + 13 * 3600 + 2700
    assert windows[0].end_ts == base + 15 * 3600
    assert windows[0].slot_count == 1

    # Window 2: 15:45 - 18:00 (16:00-16:45 and 17:00-17:45 merged across 15m pause)
    assert windows[1].start_ts == base + 15 * 3600 + 2700
    assert windows[1].end_ts == base + 18 * 3600
    assert windows[1].slot_count == 2

    in_win, cur_end, next_start = evaluate_schedule_window(windows, base + 16 * 3600 + 3000)
    assert in_win is True
    assert cur_end == windows[1].end_ts
    assert next_start is None


@pytest.mark.asyncio
async def test_storage_rollups_uploader_retry_and_csv_export(tmp_path: Path) -> None:
    cfg = DaemonConfig(
        api_url="",
        ingest_token="secret-test-token",
        calibrated=True,
        calibration_offset_db=-1.5,
    )
    cfg_path = save_config(cfg, tmp_path)
    assert (cfg_path.stat().st_mode & 0o777) == 0o600
    loaded = load_config(tmp_path)
    assert loaded.ingest_token == "secret-test-token"
    assert loaded.calibration_offset_db == -1.5

    db_path = tmp_path / "local.db"
    store = LocalStore(db_path)

    course_start = int(datetime.datetime(2026, 12, 30, 14, 0, tzinfo=BERLIN_TZ).timestamp())
    course_end = course_start + 45 * 60
    pause_min = course_start - 300

    store.upsert_courses(
        [
            PrivateCourseSlot(
                slot_id=f"slot-{course_start}-{course_end}",
                date_str="2026-12-30",
                start_ts=course_start,
                end_ts=course_end,
                raw_title="Private Reformer Blast",
                raw_category="Pilates",
                public_category="Pilates Session",
            )
        ]
    )

    # Record pause minute samples (31.0 dB) then advance into course minute with 30 dB and 40 dB samples.
    store.record_sample(FrameMetrics(ts=pause_min, laeq=31.0, lafmax=33.0, leq_speech=28.0))
    store.record_sample(FrameMetrics(ts=pause_min + 2, laeq=31.0, lafmax=33.5, leq_speech=28.0))

    r_pause = store.record_sample(FrameMetrics(ts=course_start, laeq=30.0, lafmax=35.0, leq_speech=32.0))
    assert r_pause is not None
    assert r_pause.minute_ts == pause_min
    assert r_pause.laeq == pytest.approx(31.0, abs=0.01)

    store.record_sample(FrameMetrics(ts=course_start + 2, laeq=40.0, lafmax=46.5, leq_speech=42.0))
    r_course = store.flush_open_minute()
    assert r_course is not None
    assert r_course.minute_ts == course_start
    assert r_course.laeq == pytest.approx(37.40, abs=0.02)
    assert r_course.lafmax == pytest.approx(46.5, abs=0.01)
    assert r_course.leq_speech == pytest.approx(39.40, abs=0.02)

    # Spin up local mock Cloudflare Worker endpoint: fail first with 503, succeed second with 200.
    received_batches: list[dict[str, Any]] = []
    should_fail = True

    async def handle_ingest(request: web.Request) -> web.Response:
        if request.headers.get("Authorization") != "Bearer secret-test-token":
            return web.Response(status=401, text="Unauthorized")
        if should_fail:
            return web.Response(status=503, text="D1 busy")
        received_batches.append(await request.json())
        return web.json_response({"ok": True})

    mock_app = web.Application()
    mock_app.router.add_post("/api/v1/ingest", handle_ingest)
    runner = web.AppRunner(mock_app)
    await runner.setup()
    site = web.TCPSite(runner, host="127.0.0.1", port=0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]  # type: ignore[union-attr]

    try:
        cfg.api_url = f"http://127.0.0.1:{port}"
        uploader = BatchUploader(store)
        snap = build_public_state_snapshot(
            runtime_state=RuntimeState.CAPTURING,
            mode=OperatorMode.AUTO,
            config=cfg,
            current_window_end_ts=course_end + 900,
            next_window_start_ts=None,
            now_ts=course_start + 10,
        )

        ok_first = await uploader.flush_once(cfg, snap)
        assert ok_first is False
        assert store.pending_counts() == {"samples_2s": 4, "rollups_1m": 2, "courses": 1}

        should_fail = False
        ok_second = await uploader.flush_once(cfg, snap)
        assert ok_second is True
        assert store.pending_counts() == {"samples_2s": 0, "rollups_1m": 0, "courses": 0}
        assert len(received_batches) == 1
        assert received_batches[0]["course_slots"][0]["category"] == "Pilates Session"
        assert "Private Reformer Blast" not in json.dumps(received_batches[0])
        await uploader.close()
    finally:
        await runner.cleanup()

    csv_path = tmp_path / "report.csv"
    exported = export_private_csv(db_path, csv_path, days=30, now_ts=course_end + 60)
    assert exported == 1
    with csv_path.open("r", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == 1
    row = rows[0]
    assert row["date_berlin"] == "2026-12-30"
    assert row["time_berlin"] == "14:00-14:45"
    assert row["raw_title"] == "Private Reformer Blast"
    assert row["public_category"] == "Pilates Session"
    assert row["sample_minutes"] == "1"
    assert float(row["laeq_dba"]) == pytest.approx(37.40, abs=0.02)
    assert float(row["lafmax_dba"]) == pytest.approx(46.50, abs=0.02)
    assert float(row["pause_laeq_dba"]) == pytest.approx(31.00, abs=0.02)
    assert float(row["pause_speech_db"]) == pytest.approx(28.00, abs=0.02)
    assert float(row["speech_delta_db"]) == pytest.approx(11.40, abs=0.05)
    assert row["ta_limit_dba"] == "35.0"
    assert row["exceeded"] == "true"
    store.close()


@pytest.mark.asyncio
async def test_control_web_strict_localhost_and_endpoints(tmp_path: Path) -> None:
    cfg = DaemonConfig(schedule_url="", operator_mode="MANUAL_OFF")
    save_config(cfg, tmp_path)
    daemon = NoiseMonitorDaemon(data_dir=tmp_path)

    with pytest.raises(ValueError, match="127.0.0.1"):
        await start_control_server(daemon, host="0.0.0.0", port=0)

    app = create_control_app(daemon)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, host="127.0.0.1", port=0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]  # type: ignore[union-attr]

    import aiohttp

    try:
        async with aiohttp.ClientSession() as client:
            async with client.get(f"http://127.0.0.1:{port}/") as resp:
                assert resp.status == 200
                html = await resp.text()
                assert "Auto Schedule" in html
                assert "Force ON" in html
                assert "Force OFF" in html

            async with client.post(
                f"http://127.0.0.1:{port}/local/mode",
                json={"mode": "AUTO"},
            ) as resp:
                assert resp.status == 200
                body = await resp.json()
                assert body["ok"] is True
                assert body["status"]["mode"] == "AUTO"

            async with client.post(
                f"http://127.0.0.1:{port}/local/device",
                json={"device": "auto"},
            ) as resp:
                assert resp.status == 200
                body = await resp.json()
                assert body["ok"] is True
                assert body["status"]["selected_device"] == "auto"
    finally:
        await runner.cleanup()
        await daemon.shutdown()


def test_crash_recovery_finalizes_orphaned_minutes(tmp_path: Path) -> None:
    db_path = tmp_path / "crash.db"
    store1 = LocalStore(db_path, now_ts=1_798_650_010)
    store1.record_sample(FrameMetrics(ts=1_798_650_000, laeq=30.0, lafmax=34.0, leq_speech=28.0))
    store1.record_sample(FrameMetrics(ts=1_798_650_002, laeq=40.0, lafmax=45.0, leq_speech=38.0))
    # Simulate sudden power loss / SIGKILL: close raw SQLite handle without flush_open_minute()
    store1._conn.close()

    # Reboot 2 minutes later: LocalStore must recover and energy-average the orphaned minute
    store2 = LocalStore(db_path, now_ts=1_798_650_130)
    try:
        _, rollups, _ = store2.fetch_pending_upload(now_ts=1_798_650_130)
        assert len(rollups) == 1
        assert rollups[0].minute_ts == 1_798_650_000
        assert rollups[0].sample_count == 2
        assert abs(rollups[0].laeq - 37.40) < 0.05
        assert rollups[0].lafmax == 45.0
    finally:
        store2.close()

