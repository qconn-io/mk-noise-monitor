"""Shared wire-contract batch uploader to Cloudflare Worker (/api/v1/ingest)."""

from collections.abc import Sequence
from dataclasses import dataclass
import time
from typing import Any

import aiohttp

from mk_noise.dsp import FrameMetrics
from mk_noise.schedule import ALLOWED_PUBLIC_CATEGORIES, PublicCourseSlot
from mk_noise.state import OperatorMode, PublicRuntimeState, RuntimeState, to_public_runtime_state
from mk_noise.storage import DaemonConfig, LocalStore, MinuteRollup


@dataclass(frozen=True, slots=True)
class PublicStateSnapshot:
    active: bool
    runtime_state: PublicRuntimeState
    mode: OperatorMode
    updated_ts: int
    next_window_start_ts: int | None
    current_window_end_ts: int | None
    hardware_floor_dba: float
    calibrated: bool

    def to_wire_dict(self) -> dict[str, Any]:
        return {
            "active": self.active,
            "runtime_state": self.runtime_state,
            "mode": self.mode.value,
            "updated_ts": self.updated_ts,
            "next_window_start_ts": self.next_window_start_ts,
            "current_window_end_ts": self.current_window_end_ts,
            "hardware_floor_dba": round(float(self.hardware_floor_dba), 2),
            "calibrated": bool(self.calibrated),
        }


def build_public_state_snapshot(
    runtime_state: RuntimeState,
    mode: OperatorMode,
    config: DaemonConfig,
    current_window_end_ts: int | None,
    next_window_start_ts: int | None,
    now_ts: int | None = None,
) -> PublicStateSnapshot:
    ts = int(time.time()) if now_ts is None else int(now_ts)
    return PublicStateSnapshot(
        active=(runtime_state == RuntimeState.CAPTURING),
        runtime_state=to_public_runtime_state(runtime_state),
        mode=mode,
        updated_ts=ts,
        next_window_start_ts=next_window_start_ts,
        current_window_end_ts=current_window_end_ts,
        hardware_floor_dba=config.hardware_floor_dba,
        calibrated=config.calibrated,
    )


def build_ingest_payload(
    state: PublicStateSnapshot,
    samples_2s: Sequence[FrameMetrics],
    rollups_1m: Sequence[MinuteRollup],
    course_slots: Sequence[PublicCourseSlot],
) -> dict[str, Any]:
    safe_courses: list[dict[str, Any]] = []
    for slot in course_slots:
        category = slot.category if slot.category in ALLOWED_PUBLIC_CATEGORIES else "Scheduled Session"
        safe_courses.append(
            {
                "slot_id": slot.slot_id,
                "start_ts": int(slot.start_ts),
                "end_ts": int(slot.end_ts),
                "category": category,
            }
        )

    return {
        "state": state.to_wire_dict(),
        "samples_2s": [
            {
                "ts": int(s.ts),
                "laeq": float(s.laeq),
                "lafmax": float(s.lafmax),
                "leq_speech": float(s.leq_speech),
            }
            for s in samples_2s
        ],
        "rollups_1m": [
            {
                "minute_ts": int(r.minute_ts),
                "laeq": float(r.laeq),
                "lafmax": float(r.lafmax),
                "leq_speech": float(r.leq_speech),
                "sample_count": int(r.sample_count),
            }
            for r in rollups_1m
        ],
        "course_slots": safe_courses,
    }


class BatchUploader:
    """Flushes queued SQLite telemetry and anonymized public state to Cloudflare Worker."""

    def __init__(
        self,
        store: LocalStore,
        session: aiohttp.ClientSession | None = None,
        request_timeout_sec: float = 8.0,
    ) -> None:
        self._store = store
        self._external_session = session
        self._owned_session: aiohttp.ClientSession | None = None
        self._timeout = aiohttp.ClientTimeout(total=request_timeout_sec)
        self.last_upload_ok_ts: int | None = None
        self.last_upload_error: str | None = None

    async def _get_session(self) -> aiohttp.ClientSession:
        if self._external_session is not None:
            return self._external_session
        if self._owned_session is None or self._owned_session.closed:
            self._owned_session = aiohttp.ClientSession(timeout=self._timeout)
        return self._owned_session

    async def close(self) -> None:
        if self._owned_session is not None and not self._owned_session.closed:
            await self._owned_session.close()
            self._owned_session = None

    async def flush_once(
        self,
        config: DaemonConfig,
        state: PublicStateSnapshot,
        force_heartbeat: bool = False,
    ) -> bool:
        api_url = config.api_url.strip().rstrip("/")
        token = config.ingest_token.strip()
        if not api_url or not token:
            return False

        samples, rollups, courses = self._store.fetch_pending_upload(now_ts=state.updated_ts)
        if not (force_heartbeat or samples or rollups or courses):
            return True

        payload = build_ingest_payload(
            state=state,
            samples_2s=samples,
            rollups_1m=rollups,
            course_slots=courses,
        )
        endpoint = (
            api_url if api_url.endswith("/api/v1/ingest") else f"{api_url}/api/v1/ingest"
        )
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        }

        try:
            session = await self._get_session()
            async with session.post(
                endpoint,
                json=payload,
                headers=headers,
                timeout=self._timeout,
            ) as resp:
                if resp.status == 200:
                    self._store.mark_uploaded(
                        sample_timestamps=[s.ts for s in samples],
                        rollup_timestamps=[r.minute_ts for r in rollups],
                        course_slot_ids=[c.slot_id for c in courses],
                    )
                    self.last_upload_ok_ts = int(time.time())
                    self.last_upload_error = None
                    return True
                body_preview = (await resp.text())[:200]
                self.last_upload_error = f"HTTP {resp.status}: {body_preview}"
                return False
        except (aiohttp.ClientError, TimeoutError, OSError) as exc:
            self.last_upload_error = str(exc)
            return False
