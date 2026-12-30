"""CLI entrypoint (`mk-noise`) for Fedora sensor daemon control, calibration, and CSV export."""

import argparse
import asyncio
from collections.abc import Sequence
import json
from pathlib import Path
import signal
import sys
import urllib.error
import urllib.request

from mk_noise.alsa import discover_capture_devices, resolve_capture_device
from mk_noise.calibrate import run_calibration_wizard
from mk_noise.control_web import start_control_server
from mk_noise.daemon import NoiseMonitorDaemon
from mk_noise.schedule import sync_usc_schedule
from mk_noise.state import OperatorMode
from mk_noise.storage import (
    LocalStore,
    default_data_dir,
    export_private_csv,
    load_config,
    save_config,
)


def _call_daemon_http(
    port: int,
    path: str,
    method: str = "GET",
    payload: dict[str, object] | None = None,
    timeout: float = 3.0,
) -> dict[str, object] | None:
    url = f"http://127.0.0.1:{port}{path}"
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"} if body is not None else {}
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                parsed = json.loads(resp.read().decode("utf-8"))
                return parsed if isinstance(parsed, dict) else None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None
    return None


async def _run_daemon_loop(data_dir: Path) -> int:
    daemon = NoiseMonitorDaemon(data_dir=data_dir)
    runner = await start_control_server(daemon, host="127.0.0.1", port=daemon.config.control_port)
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, daemon.request_stop)
        except NotImplementedError:
            pass
    print(
        f"mk-noise daemon listening on http://127.0.0.1:{daemon.config.control_port} "
        f"(mode={daemon.config.operator_mode}, device={daemon.config.selected_device})",
        flush=True,
    )
    try:
        await daemon.run_forever()
    finally:
        await runner.cleanup()
    return 0


def _cmd_status(data_dir: Path, as_json: bool) -> int:
    cfg = load_config(data_dir)
    live = _call_daemon_http(cfg.control_port, "/local/status", method="GET")
    if live is not None:
        if as_json:
            print(json.dumps(live, indent=2))
            return 0
        print(f"Daemon:        RUNNING (http://127.0.0.1:{cfg.control_port})")
        print(f"Runtime state: {live.get('runtime_state')} (public: {live.get('public_runtime_state')})")
        print(f"Operator mode: {live.get('mode')}")
        dev = live.get("active_device")
        if isinstance(dev, dict):
            print(
                f"Microphone:    {dev.get('card_name')} [{dev.get('alsa_device')}, {dev.get('native_format')}, {dev.get('sample_rate')} Hz]"
            )
        else:
            print(f"Microphone:    {live.get('selected_device')} (disconnected)")
        frame = live.get("latest_frame")
        if isinstance(frame, dict):
            print(
                f"Latest 2s:     LAeq={frame.get('laeq')} dB(A) | LAFmax={frame.get('lafmax')} dB(A) | 200-1000Hz={frame.get('leq_speech')} dB"
            )
        print(
            f"Calibrated:    {live.get('calibrated')} (offset={live.get('calibration_offset_db')} dB, floor={live.get('hardware_floor_dba')} dB)"
        )
        print(f"Upload queue:  {live.get('pending_uploads')}")
        return 0

    store = LocalStore(data_dir / "local.db")
    try:
        pending = store.pending_counts()
    finally:
        store.close()
    resolved = resolve_capture_device(cfg.selected_device)
    offline_info = {
        "daemon_running": False,
        "mode": cfg.operator_mode,
        "selected_device": cfg.selected_device,
        "resolved_device": resolved.alsa_device if resolved else None,
        "calibrated": cfg.calibrated,
        "calibration_offset_db": cfg.calibration_offset_db,
        "api_configured": bool(cfg.api_url and cfg.ingest_token),
        "pending_uploads": pending,
    }
    if as_json:
        print(json.dumps(offline_info, indent=2))
        return 0
    print("Daemon:        STOPPED")
    print(f"Operator mode: {cfg.operator_mode}")
    print(
        f"Microphone:    {cfg.selected_device} -> {resolved.alsa_device if resolved else 'NOT FOUND'}"
    )
    print(f"Calibrated:    {cfg.calibrated} (offset={cfg.calibration_offset_db:+.2f} dB)")
    print(f"Upload queue:  {pending}")
    return 0


def _cmd_set_mode(data_dir: Path, mode: OperatorMode) -> int:
    cfg = load_config(data_dir)
    live = _call_daemon_http(
        cfg.control_port,
        "/local/mode",
        method="POST",
        payload={"mode": mode.value},
    )
    if live is not None and live.get("ok"):
        st = live.get("status", {})
        r_state = st.get("runtime_state") if isinstance(st, dict) else "UPDATED"
        print(f"Mode set to {mode.value} (daemon runtime_state={r_state})")
        return 0
    cfg.operator_mode = mode.value
    save_config(cfg, data_dir)
    print(f"Mode saved to config.json as {mode.value} (daemon not running)")
    return 0


def _cmd_devices(data_dir: Path) -> int:
    cfg = load_config(data_dir)
    devices = discover_capture_devices()
    resolved = resolve_capture_device(cfg.selected_device, devices=devices)
    print(f"Configured selection: {cfg.selected_device}")
    if not devices:
        print("No ALSA capture hardware detected.")
        return 0
    for d in devices:
        marker = "*" if (resolved is not None and d.card_num == resolved.card_num) else " "
        tag = " [Yeti X]" if d.is_yeti_x else ""
        print(
            f"{marker} card {d.card_num} ({d.card_id}): {d.card_name}{tag} -> "
            f"{d.alsa_device} ({d.native_format}, {d.channels}ch, {d.sample_rate} Hz)"
        )
    return 0


def _cmd_set_device(data_dir: Path, dev: str) -> int:
    cfg = load_config(data_dir)
    target = dev.strip() or "auto"
    live = _call_daemon_http(
        cfg.control_port,
        "/local/device",
        method="POST",
        payload={"device": target},
    )
    if live is not None and live.get("ok"):
        print(f"Selected microphone updated to '{target}' on running daemon.")
        return 0
    cfg.selected_device = target
    save_config(cfg, data_dir)
    print(f"Selected microphone saved to config.json as '{target}'.")
    return 0


def _cmd_sync_schedule(data_dir: Path, days: int) -> int:
    cfg = load_config(data_dir)
    if days == 7:
        live = _call_daemon_http(
            cfg.control_port,
            "/local/sync-schedule",
            method="POST",
            timeout=90.0,
        )
        if live is not None and live.get("ok"):
            print(f"Synced {live.get('synced_courses')} course slots via running daemon.")
            return 0

    slots = asyncio.run(sync_usc_schedule(cfg.schedule_url, days=days))
    store = LocalStore(data_dir / "local.db")
    try:
        count = store.upsert_courses(slots)
    finally:
        store.close()
    print(f"Synced {count} course slots across {days} day(s) into {data_dir / 'local.db'}.")
    return 0


def _cmd_configure(
    data_dir: Path,
    api_url: str | None,
    ingest_token: str | None,
    schedule_url: str | None,
    gain_step: int | None,
    hardware_floor_dba: float | None,
) -> int:
    cfg = load_config(data_dir)
    if api_url is not None:
        cfg.api_url = api_url.strip()
    if ingest_token is not None:
        cfg.ingest_token = ingest_token.strip()
    if schedule_url is not None:
        cfg.schedule_url = schedule_url.strip()
    if gain_step is not None:
        cfg.alsa_gain_step = int(gain_step)
    if hardware_floor_dba is not None:
        cfg.hardware_floor_dba = float(hardware_floor_dba)
    cfg_path = save_config(cfg, data_dir)
    _call_daemon_http(cfg.control_port, "/local/reload-config", method="POST")
    print(f"Updated configuration at {cfg_path} (chmod 0600).")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="mk-noise",
        description="MK Noise Level Monitor Fedora sensor daemon (§ 201 StGB volatile RAM DSP)",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=None,
        help="Override local state directory (default ~/.local/share/mk-noise-monitor)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("run", help="Run the sensor daemon and 127.0.0.1:8765 operator panel")

    p_status = sub.add_parser("status", help="Show live daemon or local queue status")
    p_status.add_argument("--json", action="store_true", help="Output machine-readable JSON")

    sub.add_parser("on", help="Force capture ON (MANUAL_ON)")
    sub.add_parser("off", help="Force capture OFF (MANUAL_OFF)")
    sub.add_parser("auto", help="Follow merged course schedule windows (AUTO)")
    sub.add_parser("devices", help="List ALSA capture hardware devices")

    p_set_dev = sub.add_parser("set-device", help="Select 'auto' or an explicit ALSA capture device")
    p_set_dev.add_argument("device", help="ALSA device (e.g. 'auto' or 'hw:CARD=X,DEV=0')")

    p_sync = sub.add_parser("sync-schedule", help="Sync upcoming Urban Sports Club course windows")
    p_sync.add_argument("--days", type=int, default=7, help="Number of days to sync (default 7)")

    p_cal = sub.add_parser("calibrate", help="Run Google Pixel 10 Pro calibration wizard")
    p_cal.add_argument(
        "--reference-dba",
        type=float,
        default=None,
        help="Reference dB(A) level for non-interactive execution",
    )
    p_cal.add_argument(
        "--duration",
        type=float,
        default=12.0,
        help="Sampling duration in seconds (default 12)",
    )

    p_csv = sub.add_parser("export-csv", help="Export private local per-course CSV summary")
    p_csv.add_argument("--days", type=int, default=30, help="Lookback window in days (default 30)")
    p_csv.add_argument(
        "--out",
        type=Path,
        default=Path("mk-noise-private-report.csv"),
        help="Destination CSV path",
    )

    p_cfg = sub.add_parser("configure", help="Update API endpoint, bearer token, or hardware settings")
    p_cfg.add_argument("--api-url", default=None, help="Cloudflare Worker base URL")
    p_cfg.add_argument("--ingest-token", default=None, help="Bearer token for POST /api/v1/ingest")
    p_cfg.add_argument("--schedule-url", default=None, help="Urban Sports Club venue URL")
    p_cfg.add_argument("--gain-step", type=int, default=None, help="ALSA Mic Capture Volume step")
    p_cfg.add_argument(
        "--hardware-floor-dba",
        type=float,
        default=None,
        help="Measured Yeti X capsule self-noise floor dB(A)",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    data_dir = default_data_dir() if args.data_dir is None else args.data_dir

    if args.command == "run":
        return asyncio.run(_run_daemon_loop(data_dir))
    if args.command == "status":
        return _cmd_status(data_dir, as_json=bool(args.json))
    if args.command == "on":
        return _cmd_set_mode(data_dir, OperatorMode.MANUAL_ON)
    if args.command == "off":
        return _cmd_set_mode(data_dir, OperatorMode.MANUAL_OFF)
    if args.command == "auto":
        return _cmd_set_mode(data_dir, OperatorMode.AUTO)
    if args.command == "devices":
        return _cmd_devices(data_dir)
    if args.command == "set-device":
        return _cmd_set_device(data_dir, str(args.device))
    if args.command == "sync-schedule":
        return _cmd_sync_schedule(data_dir, days=int(args.days))
    if args.command == "calibrate":
        run_calibration_wizard(
            reference_dba=args.reference_dba,
            duration_sec=float(args.duration),
            data_dir=data_dir,
        )
        return 0
    if args.command == "export-csv":
        rows = export_private_csv(
            db_path=data_dir / "local.db",
            out_path=args.out,
            days=int(args.days),
        )
        print(f"Exported {rows} course row(s) to {args.out}")
        return 0
    if args.command == "configure":
        return _cmd_configure(
            data_dir=data_dir,
            api_url=args.api_url,
            ingest_token=args.ingest_token,
            schedule_url=args.schedule_url,
            gain_step=args.gain_step,
            hardware_floor_dba=args.hardware_floor_dba,
        )
    parser.error(f"Unknown command: {args.command}")
    return 2


if __name__ == "__main__":
    sys.exit(main())
