"""Async sensor daemon orchestrating state transitions, ALSA stream lifecycle, schedule sync, and uploads."""

import asyncio
from collections import deque
import datetime
import math
from pathlib import Path
import subprocess
import time
from typing import Any

from mk_noise.alsa import (
    AlsaCaptureStream,
    CaptureDevice,
    discover_capture_devices,
    resolve_capture_device,
)
from mk_noise.call_guard import CallGuard
from mk_noise.dsp import AcousticProcessor, FrameMetrics, energy_avg_db
from mk_noise.schedule import (
    BERLIN_TZ,
    evaluate_schedule_window,
    sync_usc_schedule,
)
from mk_noise.state import (
    OperatorMode,
    RuntimeState,
    evaluate_capture_state,
    to_public_runtime_state,
)
from mk_noise.storage import (
    DaemonConfig,
    LocalStore,
    default_data_dir,
    load_config,
    save_config,
)
from mk_noise.uploader import BatchUploader, build_public_state_snapshot


def _notify_desktop(summary: str, body: str, notify_bin: str = "/usr/bin/notify-send") -> None:
    try:
        subprocess.Popen(
            [notify_bin, "-a", "MK Noise Monitor", summary, body],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except OSError:
        pass


class NoiseMonitorDaemon:
    """Single-loop daemon owner for ALSA capture, local SQLite WAL storage, and 10s batch uploads."""

    def __init__(self, data_dir: Path | None = None) -> None:
        self.data_dir = default_data_dir() if data_dir is None else data_dir
        self.config: DaemonConfig = load_config(self.data_dir)
        self.store = LocalStore(self.data_dir / "local.db")
        self.processor = AcousticProcessor(
            sample_rate=48000,
            calibration_offset_db=self.config.calibration_offset_db,
        )
        self.call_guard = CallGuard(cooldown_sec=15.0)
        self.uploader = BatchUploader(self.store)
        self.capture_stream = AlsaCaptureStream(
            processor=self.processor,
            on_frame=self._handle_frame,
            on_stream_drop=self._handle_stream_drop,
        )

        self.runtime_state: RuntimeState = RuntimeState.IDLE_SCHEDULE
        self.latest_frame: FrameMetrics | None = None
        self._recent_clean_frames: deque[FrameMetrics] = deque(maxlen=15)
        self.in_schedule_window: bool = False
        self.current_window_end_ts: int | None = None
        self.next_window_start_ts: int | None = None
        self.call_active: bool = False
        self.resolved_device: CaptureDevice | None = None

        self.sync_in_progress: bool = False
        self.last_sync_ts: int | None = None
        self.last_sync_count: int = 0
        self.last_sync_error: str | None = None

        self._stream_dropped_flag = False
        self._last_device_probe_mono = 0.0
        self._last_upload_mono = 0.0
        self._last_auto_sync_mono = 0.0
        self._stop_event = asyncio.Event()
        self._sync_lock = asyncio.Lock()
        self._bg_sync_task: asyncio.Task[Any] | None = None

    def _handle_stream_drop(self) -> None:
        self._stream_dropped_flag = True

    async def _handle_frame(self, frame: FrameMetrics) -> None:
        if self.runtime_state != RuntimeState.CAPTURING:
            return
        self.latest_frame = frame
        if not frame.is_local_transient:
            self._recent_clean_frames.append(frame)
        self.store.record_sample(frame)

    def _recent_10s_clean_laeq(self) -> float | None:
        if not self._recent_clean_frames:
            return None
        recent_five = list(self._recent_clean_frames)[-5:]
        return round(energy_avg_db([f.laeq for f in recent_five]), 2)

    async def step_once(self) -> None:
        now_ts = int(time.time())
        now_mono = time.monotonic()

        windows = self.store.get_capture_windows(now_ts=now_ts)
        in_win, cur_end, next_start = evaluate_schedule_window(windows, now_ts)
        self.in_schedule_window = in_win
        self.current_window_end_ts = cur_end
        self.next_window_start_ts = next_start

        if self.config.auto_pause_on_call:
            self.call_active = await self.call_guard.is_call_active()
        else:
            self.call_guard.reset()
            self.call_active = False

        probe_needed = (
            self._stream_dropped_flag
            or self.resolved_device is None
            or (now_mono - self._last_device_probe_mono) >= 2.0
        )
        if probe_needed:
            self._last_device_probe_mono = now_mono
            if self._stream_dropped_flag:
                self._stream_dropped_flag = False
                await self.capture_stream.stop()
            self.resolved_device = resolve_capture_device(self.config.selected_device)

        mode = self.config.parsed_mode()
        next_state = evaluate_capture_state(
            mode=mode,
            in_schedule_window=in_win,
            call_active=self.call_active,
            device_ready=(self.resolved_device is not None),
        )

        prev_state = self.runtime_state
        state_changed = next_state != prev_state

        if state_changed:
            if prev_state == RuntimeState.CAPTURING:
                await self.capture_stream.stop()
                self.store.flush_open_minute()
            self.runtime_state = next_state
            self._emit_transition_notification(prev_state, next_state)

        if next_state == RuntimeState.CAPTURING and self.resolved_device is not None:
            if (
                not self.capture_stream.is_running
                or self.capture_stream.active_device != self.resolved_device
            ):
                await self.capture_stream.start(
                    self.resolved_device,
                    gain_step=self.config.alsa_gain_step,
                )
        elif self.capture_stream.is_running:
            await self.capture_stream.stop()
            self.store.flush_open_minute()

        pending = self.store.pending_counts()
        has_backlog = (pending["samples_2s"] > 20) or (pending["rollups_1m"] > 1)
        upload_interval = 2.0 if (has_backlog and self.uploader.last_upload_error is None) else 10.0

        if state_changed or (now_mono - self._last_upload_mono) >= upload_interval:
            self._last_upload_mono = now_mono
            snap = build_public_state_snapshot(
                runtime_state=self.runtime_state,
                mode=mode,
                config=self.config,
                current_window_end_ts=self.current_window_end_ts,
                next_window_start_ts=self.next_window_start_ts,
                now_ts=now_ts,
            )
            await self.uploader.flush_once(
                config=self.config,
                state=snap,
                force_heartbeat=state_changed,
            )

        if self.config.schedule_url and not self.sync_in_progress:
            needs_initial_sync = (self._last_auto_sync_mono == 0.0) and (len(windows) == 0)
            retry_interval = 300.0 if (self.last_sync_error is not None) else 43200.0
            needs_periodic_sync = (self._last_auto_sync_mono > 0.0) and (
                (now_mono - self._last_auto_sync_mono) >= retry_interval
            )
            if needs_initial_sync or needs_periodic_sync:
                self._last_auto_sync_mono = now_mono
                self._bg_sync_task = asyncio.create_task(self._run_bg_sync())

    async def _run_bg_sync(self) -> None:
        try:
            await self.sync_schedule(days=7)
        except Exception:
            pass

    def _emit_transition_notification(self, prev: RuntimeState, curr: RuntimeState) -> None:
        if curr == RuntimeState.PAUSED_CALL and prev == RuntimeState.CAPTURING:
            _notify_desktop("Capture paused for call", "Non-Yeti microphone stream detected.")
        elif curr == RuntimeState.RECOVERING_USB and prev != RuntimeState.RECOVERING_USB:
            _notify_desktop("Microphone disconnected", "Polling ALSA every 2s for USB reconnect.")
        elif prev == RuntimeState.RECOVERING_USB and curr == RuntimeState.CAPTURING:
            _notify_desktop("Microphone recovered", "ALSA gain re-pinned and capture resumed.")

    async def run_forever(self) -> None:
        self._stop_event.clear()
        await self.step_once()
        try:
            while not self._stop_event.is_set():
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=1.0)
                except asyncio.TimeoutError:
                    await self.step_once()
        finally:
            await self.shutdown()

    def request_stop(self) -> None:
        self._stop_event.set()

    async def shutdown(self) -> None:
        if self._bg_sync_task is not None and not self._bg_sync_task.done():
            self._bg_sync_task.cancel()
            try:
                await self._bg_sync_task
            except (asyncio.CancelledError, Exception):
                pass
        await self.capture_stream.stop()
        self.store.flush_open_minute()
        await self.uploader.close()
        self.store.close()

    async def set_mode(self, mode: OperatorMode) -> dict[str, Any]:
        self.config.operator_mode = mode.value
        save_config(self.config, self.data_dir)
        await self.step_once()
        return self.status_dict()

    async def set_device(self, selected_device: str) -> dict[str, Any]:
        self.config.selected_device = selected_device.strip() or "auto"
        save_config(self.config, self.data_dir)
        self._last_device_probe_mono = 0.0
        self.resolved_device = resolve_capture_device(self.config.selected_device)
        if self.capture_stream.is_running and self.capture_stream.active_device != self.resolved_device:
            await self.capture_stream.stop()
            self.store.flush_open_minute()
        await self.step_once()
        return self.status_dict()

    async def reload_config(self) -> dict[str, Any]:
        old_offset = self.config.calibration_offset_db
        self.config = load_config(self.data_dir)
        delta = self.config.calibration_offset_db - old_offset
        self.processor.calibration_offset_db = self.config.calibration_offset_db
        if delta != 0.0:
            self._shift_buffered_frames(delta)
        self._last_device_probe_mono = 0.0
        await self.step_once()
        return self.status_dict()

    def _shift_buffered_frames(self, delta_db: float) -> None:
        if delta_db == 0.0:
            return
        self._recent_clean_frames = deque(
            (
                FrameMetrics(
                    ts=f.ts,
                    laeq=round(f.laeq + delta_db, 2),
                    lafmax=round(f.lafmax + delta_db, 2),
                    leq_speech=round(f.leq_speech + delta_db, 2),
                    leq_high=round(f.leq_high + delta_db, 2),
                    is_local_transient=f.is_local_transient,
                )
                for f in self._recent_clean_frames
            ),
            maxlen=self._recent_clean_frames.maxlen,
        )
        if self.latest_frame is not None:
            lf = self.latest_frame
            self.latest_frame = FrameMetrics(
                ts=lf.ts,
                laeq=round(lf.laeq + delta_db, 2),
                lafmax=round(lf.lafmax + delta_db, 2),
                leq_speech=round(lf.leq_speech + delta_db, 2),
                leq_high=round(lf.leq_high + delta_db, 2),
                is_local_transient=lf.is_local_transient,
            )

    async def quick_calibrate(
        self,
        reference_dba: float | None = None,
        explicit_offset_db: float | None = None,
    ) -> dict[str, Any]:
        if explicit_offset_db is not None:
            raw_explicit = float(explicit_offset_db)
            if not math.isfinite(raw_explicit) or not (-120.0 <= raw_explicit <= 120.0):
                raise ValueError("explicit_offset_db must be a finite number between -120 and 120")
            new_offset = round(raw_explicit, 2)
        elif reference_dba is not None:
            target_ref = float(reference_dba)
            if not math.isfinite(target_ref) or not (10.0 <= target_ref <= 140.0):
                raise ValueError("reference_dba must be a finite number between 10 and 140 dB(A)")
            measured_clean = self._recent_10s_clean_laeq()
            if measured_clean is None:
                if self.latest_frame is None:
                    raise ValueError(
                        "No live acoustic frame captured yet; enable capture first or set a manual offset"
                    )
                measured_clean = self.latest_frame.laeq
            uncalibrated_laeq = measured_clean - self.config.calibration_offset_db
            new_offset = round(target_ref - uncalibrated_laeq, 2)
        else:
            raise ValueError("Provide either reference_dba or explicit_offset_db")

        delta = new_offset - self.config.calibration_offset_db
        self.config.calibration_offset_db = new_offset
        self.config.calibrated = True
        save_config(self.config, self.data_dir)
        self.processor.calibration_offset_db = new_offset
        self._shift_buffered_frames(delta)

        now_ts = int(time.time())
        self._last_upload_mono = time.monotonic()
        snap = build_public_state_snapshot(
            runtime_state=self.runtime_state,
            mode=self.config.parsed_mode(),
            config=self.config,
            current_window_end_ts=self.current_window_end_ts,
            next_window_start_ts=self.next_window_start_ts,
            now_ts=now_ts,
        )
        await self.uploader.flush_once(
            config=self.config,
            state=snap,
            force_heartbeat=True,
        )
        return self.status_dict()

    async def sync_schedule(self, days: int = 7) -> int:
        if not self.config.schedule_url.strip():
            return 0
        async with self._sync_lock:
            self.sync_in_progress = True
            self.last_sync_error = None
            try:
                slots = await sync_usc_schedule(self.config.schedule_url, days=days)
                count = self.store.upsert_courses(slots)
                self.last_sync_ts = int(time.time())
                self.last_sync_count = count
                self._last_auto_sync_mono = time.monotonic()
                self._last_upload_mono = 0.0
                await self.step_once()
                return count
            except Exception as exc:
                self.last_sync_error = str(exc)
                raise
            finally:
                self.sync_in_progress = False

    def status_dict(self) -> dict[str, Any]:
        now_ts = int(time.time())
        berlin_now = datetime.datetime.fromtimestamp(now_ts, BERLIN_TZ)
        day_start = int(
            berlin_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        )
        day_end = day_start + 86400

        devices = discover_capture_devices()
        today_courses = self.store.get_courses_in_range(day_start, day_end)
        transient_stats = self.store.transient_stats_today(now_ts=now_ts)
        windows = self.store.get_capture_windows(now_ts=now_ts)
        today_windows = [
            {
                "start_ts": w.start_ts,
                "end_ts": w.end_ts,
                "start_berlin": datetime.datetime.fromtimestamp(w.start_ts, BERLIN_TZ).strftime(
                    "%Y-%m-%d %H:%M"
                ),
                "end_berlin": datetime.datetime.fromtimestamp(w.end_ts, BERLIN_TZ).strftime(
                    "%H:%M"
                ),
                "slot_count": w.slot_count,
            }
            for w in windows
            if w.end_ts >= day_start and w.start_ts <= (day_end + 86400)
        ]

        return {
            "runtime_state": self.runtime_state.value,
            "public_runtime_state": to_public_runtime_state(self.runtime_state),
            "mode": self.config.parsed_mode().value,
            "selected_device": self.config.selected_device,
            "active_device": (
                {
                    "card_id": self.resolved_device.card_id,
                    "card_name": self.resolved_device.card_name,
                    "alsa_device": self.resolved_device.alsa_device,
                    "native_format": self.resolved_device.native_format,
                    "channels": self.resolved_device.channels,
                    "sample_rate": self.resolved_device.sample_rate,
                    "is_yeti_x": self.resolved_device.is_yeti_x,
                }
                if self.resolved_device is not None
                else None
            ),
            "available_devices": [
                {
                    "card_num": d.card_num,
                    "card_id": d.card_id,
                    "card_name": d.card_name,
                    "long_name": d.long_name,
                    "alsa_device": d.alsa_device,
                    "native_format": d.native_format,
                    "channels": d.channels,
                    "sample_rate": d.sample_rate,
                    "is_yeti_x": d.is_yeti_x,
                }
                for d in devices
            ],
            "latest_frame": (
                {
                    "ts": self.latest_frame.ts,
                    "laeq": self.latest_frame.laeq,
                    "lafmax": self.latest_frame.lafmax,
                    "leq_speech": self.latest_frame.leq_speech,
                    "leq_high": self.latest_frame.leq_high,
                    "crest_db": round(self.latest_frame.lafmax - self.latest_frame.laeq, 2),
                    "is_local_transient": self.latest_frame.is_local_transient,
                }
                if self.latest_frame is not None
                else None
            ),
            "recent_10s_clean_laeq": self._recent_10s_clean_laeq(),
            "transients_filtered_today": transient_stats["filtered_frames_today"],
            "total_frames_today": transient_stats["total_frames_today"],
            "calibrated": self.config.calibrated,
            "calibration_offset_db": self.config.calibration_offset_db,
            "hardware_floor_dba": self.config.hardware_floor_dba,
            "alsa_gain_step": self.config.alsa_gain_step,
            "call_active": self.call_active,
            "in_schedule_window": self.in_schedule_window,
            "current_window_end_ts": self.current_window_end_ts,
            "next_window_start_ts": self.next_window_start_ts,
            "today_windows": today_windows,
            "today_courses": [
                {
                    "slot_id": c.slot_id,
                    "start_ts": c.start_ts,
                    "end_ts": c.end_ts,
                    "time_berlin": (
                        f"{datetime.datetime.fromtimestamp(c.start_ts, BERLIN_TZ).strftime('%H:%M')}"
                        f"–{datetime.datetime.fromtimestamp(c.end_ts, BERLIN_TZ).strftime('%H:%M')}"
                    ),
                    "raw_title": c.raw_title,
                    "public_category": c.public_category,
                }
                for c in today_courses
            ],
            "pending_uploads": self.store.pending_counts(),
            "api_configured": bool(self.config.api_url.strip() and self.config.ingest_token.strip()),
            "last_upload_ok_ts": self.uploader.last_upload_ok_ts,
            "last_upload_error": self.uploader.last_upload_error,
            "sync_in_progress": self.sync_in_progress,
            "last_sync_ts": self.last_sync_ts,
            "last_sync_count": self.last_sync_count,
            "last_sync_error": self.last_sync_error,
        }
