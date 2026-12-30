"""PipeWire inspector pausing acoustic capture whenever a non-Yeti microphone is active."""

import asyncio
import json
import time
from collections.abc import Callable
from typing import Any

WATCHED_MEDIA_CLASSES = frozenset({"Audio/Source", "Stream/Input/Audio"})
IDENTITY_KEYS = (
    "alsa.card_name",
    "alsa.long_card_name",
    "node.name",
    "node.description",
    "node.nick",
    "target.object",
)


def _matches_yeti(props: dict[str, Any]) -> bool:
    for key in IDENTITY_KEYS:
        val = props.get(key)
        if isinstance(val, str) and "yeti" in val.lower():
            return True
    return False


def _is_peak_monitor_stream(props: dict[str, Any]) -> bool:
    monitor_flag = props.get("stream.monitor")
    if monitor_flag is True or (isinstance(monitor_flag, str) and monitor_flag.lower() == "true"):
        return True
    return False


def has_active_non_yeti_input(pw_objects: list[dict[str, Any]]) -> bool:
    for obj in pw_objects:
        if not isinstance(obj, dict):
            continue
        info = obj.get("info")
        if not isinstance(info, dict):
            continue
        if info.get("state") != "running":
            continue
        props = info.get("props")
        if not isinstance(props, dict):
            continue
        media_class = props.get("media.class")
        if media_class not in WATCHED_MEDIA_CLASSES:
            continue
        if _matches_yeti(props) or _is_peak_monitor_stream(props):
            continue
        return True
    return False


async def query_pipewire_non_yeti_active(
    pw_dump_bin: str = "/usr/bin/pw-dump",
    timeout_sec: float = 2.0,
) -> bool:
    proc: asyncio.subprocess.Process | None = None
    try:
        proc = await asyncio.create_subprocess_exec(
            pw_dump_bin,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout_sec)
        if proc.returncode != 0 or not stdout:
            return False
        parsed = json.loads(stdout.decode("utf-8", errors="replace"))
        if not isinstance(parsed, list):
            return False
        return has_active_non_yeti_input(parsed)
    except (OSError, asyncio.TimeoutError, ValueError):
        if proc is not None and proc.returncode is None:
            try:
                proc.kill()
                await proc.wait()
            except OSError:
                pass
        return False


class CallGuard:
    """Tracks PipeWire call activity with a post-call tail cooldown."""

    def __init__(
        self,
        cooldown_sec: float = 15.0,
        pw_dump_bin: str = "/usr/bin/pw-dump",
        timeout_sec: float = 2.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.cooldown_sec = cooldown_sec
        self.pw_dump_bin = pw_dump_bin
        self.timeout_sec = timeout_sec
        self._clock = clock
        self._last_active_mono: float | None = None

    def evaluate(self, raw_active: bool, now: float | None = None) -> bool:
        ts = self._clock() if now is None else now
        if raw_active:
            self._last_active_mono = ts
            return True
        if self._last_active_mono is not None and (ts - self._last_active_mono) < self.cooldown_sec:
            return True
        return False

    def reset(self) -> None:
        self._last_active_mono = None

    async def is_call_active(self) -> bool:
        raw_active = await query_pipewire_non_yeti_active(
            pw_dump_bin=self.pw_dump_bin,
            timeout_sec=self.timeout_sec,
        )
        return self.evaluate(raw_active)
