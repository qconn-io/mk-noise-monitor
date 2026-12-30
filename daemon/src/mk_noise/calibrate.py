"""Guided & non-interactive acoustic calibration wizard tailored for Google Pixel 10 Pro."""

import json
from pathlib import Path
import sys
import time
import urllib.error
import urllib.request

from mk_noise.alsa import capture_live_frames_sync, resolve_capture_device
from mk_noise.dsp import AcousticProcessor, FrameMetrics, energy_avg_db
from mk_noise.storage import default_data_dir, load_config, save_config

DEFAULT_QUIET_REFERENCE_DBA = 31.8


def _local_api_call(
    port: int,
    path: str,
    method: str = "GET",
    payload: dict[str, object] | None = None,
) -> dict[str, object] | None:
    url = f"http://127.0.0.1:{port}{path}"
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            if resp.status == 200:
                parsed = json.loads(resp.read().decode("utf-8"))
                return parsed if isinstance(parsed, dict) else None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return None
    return None


def run_calibration_wizard(
    reference_dba: float | None = None,
    duration_sec: float = 12.0,
    data_dir: Path | None = None,
) -> float:
    base_dir = default_data_dir() if data_dir is None else data_dir
    config = load_config(base_dir)
    interactive = reference_dba is None and sys.stdin.isatty()

    if interactive:
        print("=== MK Noise Level Monitor — Google Pixel 10 Pro Calibration Wizard ===")
        print()
        print("1. Install a free open-source Class-2 reference app on your Google Pixel 10 Pro:")
        print("   - OpeNoise (ARPA Piemonte, open-source on F-Droid / Google Play)")
        print("   - NoiseCapture (CNRS / Universite Gustave Eiffel, open-source)")
        print("2. On the back of the Blue Yeti X, press the physical pattern button until")
        print("   the Omnidirectional (circle 'O') LED is lit.")
        print("3. Place your Google Pixel 10 Pro bottom microphone right beside the Yeti X")
        print("   capsule at the permanent monitoring spot in a quiet room (or steady pink noise).")
        print(f"4. ALSA digital capture gain will be pinned to step {config.alsa_gain_step} (+10 dB).")
        print()
        input(f"Press Enter to sample {duration_sec:.0f} seconds of live Yeti X levels...")

    daemon_status = _local_api_call(config.control_port, "/local/status", method="GET")
    saved_mode: str | None = None
    if daemon_status is not None and daemon_status.get("runtime_state") == "CAPTURING":
        saved_mode = str(daemon_status.get("mode", config.operator_mode))
        _local_api_call(
            config.control_port,
            "/local/mode",
            method="POST",
            payload={"mode": "MANUAL_OFF"},
        )
        time.sleep(0.35)

    try:
        device = resolve_capture_device(config.selected_device)
        if device is None:
            raise RuntimeError(
                f"Capture device '{config.selected_device}' is not connected. Plug in the Yeti X or run 'mk-noise devices'."
            )

        print(
            f"Sampling {duration_sec:.0f}s from {device.card_name} ({device.alsa_device}, {device.native_format}, gain={config.alsa_gain_step})..."
        )
        processor = AcousticProcessor(sample_rate=device.sample_rate, calibration_offset_db=0.0)

        def _print_tick(frame: FrameMetrics) -> None:
            print(
                f"  2s block: raw LAeq={frame.laeq:5.2f} dB(A) | LAFmax={frame.lafmax:5.2f} dB(A) | 200-1000Hz={frame.leq_speech:5.2f} dB"
            )

        frames = capture_live_frames_sync(
            device=device,
            duration_sec=duration_sec,
            processor=processor,
            gain_step=config.alsa_gain_step,
            on_frame=_print_tick,
        )
        if not frames:
            raise RuntimeError("No 2-second audio blocks were captured from ALSA.")

        raw_laeq = round(energy_avg_db([f.laeq for f in frames]), 2)
        print(f"\nMeasured uncalibrated Yeti X LAeq: {raw_laeq:.2f} dB(A)")

        if reference_dba is not None:
            target_dba = float(reference_dba)
        elif interactive:
            prompt = (
                f"Enter LAeq dB(A) shown on Google Pixel 10 Pro "
                f"[press Enter for {DEFAULT_QUIET_REFERENCE_DBA:.1f} dB(A) quiet-room reference]: "
            )
            ans = input(prompt).strip()
            target_dba = DEFAULT_QUIET_REFERENCE_DBA if not ans else float(ans)
        else:
            target_dba = DEFAULT_QUIET_REFERENCE_DBA

        offset_db = round(target_dba - raw_laeq, 2)
        config = load_config(base_dir)
        config.calibration_offset_db = offset_db
        config.calibrated = True
        if saved_mode is not None:
            config.operator_mode = saved_mode
        save_config(config, base_dir)
    finally:
        if daemon_status is not None:
            _local_api_call(config.control_port, "/local/reload-config", method="POST")

    print(
        f"Saved calibration_offset_db = {offset_db:+.2f} dB (reference {target_dba:.2f} dB(A), calibrated=true)."
    )
    return offset_db
