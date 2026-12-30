"""ALSA capture hardware discovery, Yeti X gain pinning, and USB-hotplug resilient PCM reader."""

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
import io
from pathlib import Path
import re
import subprocess
import threading
import time

from mk_noise.dsp import AcousticProcessor, FrameMetrics, SampleFormat, bytes_per_sample

YETI_USB_ID = "046d:0aaf"
CARD_HEADER_RE = re.compile(r"^\s*(\d+)\s+\[([^\]]+)\]\s*:\s*\S+\s+-\s+(.+)$")
ARECORD_CARD_RE = re.compile(r"^card\s+(\d+):", re.MULTILINE)


@dataclass(frozen=True, slots=True)
class CaptureDevice:
    card_num: int
    card_id: str
    card_name: str
    long_name: str
    alsa_device: str
    native_format: SampleFormat
    channels: int
    sample_rate: int
    is_yeti_x: bool


def _query_arecord_capture_card_nums(arecord_bin: str = "/usr/bin/arecord") -> set[int]:
    try:
        res = subprocess.run(
            [arecord_bin, "-l"],
            capture_output=True,
            text=True,
            timeout=2.0,
            check=False,
        )
        if res.returncode != 0:
            return set()
        return {int(m.group(1)) for m in ARECORD_CARD_RE.finditer(res.stdout)}
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return set()


def _parse_stream0_capture(stream_text: str) -> tuple[bool, SampleFormat | None, int | None, set[int]]:
    if "Capture:" not in stream_text:
        return False, None, None, set()
    capture_section = stream_text.split("Capture:", 1)[1]
    if "Playback:" in capture_section:
        capture_section = capture_section.split("Playback:", 1)[0]

    fmt: SampleFormat | None = None
    channels: int | None = None
    rates: set[int] = set()

    for line in capture_section.splitlines():
        stripped = line.strip()
        if stripped.startswith("Format:") and fmt is None:
            raw_fmt = stripped.split(":", 1)[1].strip()
            if raw_fmt in ("S24_3LE", "S16_LE", "S32_LE"):
                fmt = raw_fmt  # type: ignore[assignment]
        elif stripped.startswith("Channels:") and channels is None:
            try:
                channels = int(stripped.split(":", 1)[1].strip())
            except ValueError:
                pass
        elif stripped.startswith("Rates:") and not rates:
            raw_rates = stripped.split(":", 1)[1]
            for token in re.findall(r"\d+", raw_rates):
                rates.add(int(token))

    return True, fmt, channels, rates


def discover_capture_devices(
    proc_asound: Path = Path("/proc/asound"),
    arecord_bin: str = "/usr/bin/arecord",
) -> list[CaptureDevice]:
    cards_path = proc_asound / "cards"
    if not cards_path.is_file():
        return []

    lines = cards_path.read_text(encoding="utf-8", errors="replace").splitlines()
    parsed_cards: list[tuple[int, str, str, str]] = []
    idx = 0
    while idx < len(lines):
        match = CARD_HEADER_RE.match(lines[idx])
        if match:
            card_num = int(match.group(1))
            card_id = match.group(2).strip()
            card_name = match.group(3).strip()
            long_name = card_name
            if idx + 1 < len(lines) and not CARD_HEADER_RE.match(lines[idx + 1]):
                candidate_long = lines[idx + 1].strip()
                if candidate_long:
                    long_name = candidate_long
                idx += 1
            parsed_cards.append((card_num, card_id, card_name, long_name))
        idx += 1

    use_default_proc = proc_asound == Path("/proc/asound")
    arecord_cards = _query_arecord_capture_card_nums(arecord_bin) if use_default_proc else set()

    devices: list[CaptureDevice] = []
    for card_num, card_id, card_name, long_name in parsed_cards:
        card_dir = proc_asound / f"card{card_num}"
        stream0_path = card_dir / "stream0"
        usbid_path = card_dir / "usbid"

        has_stream_capture = False
        stream_fmt: SampleFormat | None = None
        stream_ch: int | None = None
        stream_rates: set[int] = set()

        if stream0_path.is_file():
            stream_text = stream0_path.read_text(encoding="utf-8", errors="replace")
            has_stream_capture, stream_fmt, stream_ch, stream_rates = _parse_stream0_capture(
                stream_text
            )

        has_pcm_capture = False
        if card_dir.is_dir():
            has_pcm_capture = any(
                entry.name.startswith("pcm") and entry.name.endswith("c")
                for entry in card_dir.iterdir()
            )

        if not (has_stream_capture or has_pcm_capture or (card_num in arecord_cards)):
            continue

        usb_id = ""
        if usbid_path.is_file():
            usb_id = usbid_path.read_text(encoding="utf-8", errors="replace").strip().lower()

        is_yeti_x = (
            card_id == "X"
            or usb_id == YETI_USB_ID
            or "yeti" in card_name.lower()
            or "yeti" in long_name.lower()
        )

        if is_yeti_x:
            native_format: SampleFormat = stream_fmt or "S24_3LE"
            channels = stream_ch if (stream_ch and stream_ch >= 1) else 2
            sample_rate = 48000 if (not stream_rates or 48000 in stream_rates) else max(stream_rates)
            alsa_device = f"hw:CARD={card_id},DEV=0"
        else:
            native_format = "S16_LE"
            channels = 2
            sample_rate = 48000
            alsa_device = f"plughw:CARD={card_id},DEV=0"

        devices.append(
            CaptureDevice(
                card_num=card_num,
                card_id=card_id,
                card_name=card_name,
                long_name=long_name,
                alsa_device=alsa_device,
                native_format=native_format,
                channels=channels,
                sample_rate=sample_rate,
                is_yeti_x=is_yeti_x,
            )
        )

    return devices


def resolve_capture_device(
    selected_device: str,
    devices: Sequence[CaptureDevice] | None = None,
) -> CaptureDevice | None:
    """Resolve 'auto' (Yeti X) or an explicit ALSA device/card ID against connected capture hardware."""
    available = discover_capture_devices() if devices is None else list(devices)
    target = (selected_device or "auto").strip()

    if target.lower() == "auto":
        for dev in available:
            if dev.is_yeti_x:
                return dev
        return None

    for dev in available:
        if target in (dev.alsa_device, dev.card_id, f"hw:CARD={dev.card_id},DEV=0", f"plughw:CARD={dev.card_id},DEV=0"):
            if target.startswith(("hw:", "plughw:")) and target != dev.alsa_device:
                is_direct_hw = target.startswith("hw:") and dev.is_yeti_x
                return CaptureDevice(
                    card_num=dev.card_num,
                    card_id=dev.card_id,
                    card_name=dev.card_name,
                    long_name=dev.long_name,
                    alsa_device=target,
                    native_format=dev.native_format if is_direct_hw else "S16_LE",
                    channels=dev.channels,
                    sample_rate=48000,
                    is_yeti_x=dev.is_yeti_x,
                )
            return dev

    card_match = re.search(r"CARD=([^,]+)", target)
    if card_match:
        wanted_id = card_match.group(1)
        for dev in available:
            if dev.card_id == wanted_id:
                return CaptureDevice(
                    card_num=dev.card_num,
                    card_id=dev.card_id,
                    card_name=dev.card_name,
                    long_name=dev.long_name,
                    alsa_device=target,
                    native_format=dev.native_format if target.startswith("hw:") else "S16_LE",
                    channels=dev.channels,
                    sample_rate=48000,
                    is_yeti_x=dev.is_yeti_x,
                )

    return None


def pin_alsa_gain(
    card_id: str,
    volume_step: int = 10,
    amixer_bin: str = "/usr/bin/amixer",
) -> bool:
    """Pin 'Mic Capture Switch' on and 'Mic Capture Volume' to volume_step (best-effort on fallback cards)."""
    commands = [
        [amixer_bin, "-c", card_id, "-q", "cset", "name='Mic Capture Switch'", "on"],
        [amixer_bin, "-c", card_id, "-q", "cset", "name='Mic Capture Volume'", str(int(volume_step))],
    ]
    all_ok = True
    for cmd in commands:
        try:
            res = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=3.0,
                check=False,
            )
            if res.returncode != 0:
                all_ok = False
        except (OSError, subprocess.TimeoutExpired):
            all_ok = False
    return all_ok


def read_exact_into(raw_stream: io.RawIOBase, buf: bytearray) -> bool:
    """Read len(buf) bytes directly into mutable buf with zero intermediate bytes objects."""
    view = memoryview(buf)
    offset = 0
    total = len(buf)
    while offset < total:
        n = raw_stream.readinto(view[offset:])
        if n is None or n <= 0:
            if offset > 0:
                view[:offset] = b"\x00" * offset
            return False
        offset += n
    return True


def capture_live_frames_sync(
    device: CaptureDevice,
    duration_sec: float,
    processor: AcousticProcessor,
    gain_step: int = 10,
    arecord_bin: str = "/usr/bin/arecord",
    amixer_bin: str = "/usr/bin/amixer",
    stop_event: threading.Event | None = None,
    on_frame: Callable[[FrameMetrics], None] | None = None,
) -> list[FrameMetrics]:
    """Capture 2.0s blocks synchronously for calibration or worker thread execution."""
    pin_alsa_gain(device.card_id, volume_step=gain_step, amixer_bin=amixer_bin)
    processor.reset()

    bps = bytes_per_sample(device.native_format)
    chunk_bytes = int(device.sample_rate * 2) * device.channels * bps
    raw_buf = bytearray(chunk_bytes)
    target_blocks = max(1, int(round(duration_sec / 2.0)))

    cmd = [
        arecord_bin,
        "-D",
        device.alsa_device,
        "-f",
        device.native_format,
        "-c",
        str(device.channels),
        "-r",
        str(device.sample_rate),
        "-t",
        "raw",
        "-q",
    ]
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        bufsize=0,
    )
    results: list[FrameMetrics] = []
    try:
        assert proc.stdout is not None
        raw_stdout = proc.stdout if isinstance(proc.stdout, io.RawIOBase) else proc.stdout.raw  # type: ignore[attr-defined]
        while len(results) < target_blocks:
            if stop_event is not None and stop_event.is_set():
                break
            ok = read_exact_into(raw_stdout, raw_buf)
            if not ok:
                break
            metrics = processor.process_pcm_chunk(
                raw_buf,
                sample_format=device.native_format,
                channels=device.channels,
                ts=(int(time.time()) // 2) * 2,
            )
            results.append(metrics)
            if on_frame is not None:
                on_frame(metrics)
    finally:
        if len(raw_buf) > 0:
            raw_buf[:] = b"\x00" * len(raw_buf)
        _terminate_process(proc)
    return results


def _terminate_process(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=1.0)
        except (OSError, subprocess.TimeoutExpired):
            try:
                proc.kill()
                proc.wait(timeout=1.0)
            except (OSError, subprocess.TimeoutExpired):
                pass
    else:
        try:
            proc.wait(timeout=0.5)
        except (OSError, subprocess.TimeoutExpired):
            pass


class AlsaCaptureStream:
    """Supervises one open arecord pipe while RuntimeState == CAPTURING; closes cleanly otherwise."""

    def __init__(
        self,
        processor: AcousticProcessor,
        on_frame: Callable[[FrameMetrics], Awaitable[None]],
        on_stream_drop: Callable[[], None],
        arecord_bin: str = "/usr/bin/arecord",
        amixer_bin: str = "/usr/bin/amixer",
    ) -> None:
        self._processor = processor
        self._on_frame = on_frame
        self._on_stream_drop = on_stream_drop
        self._arecord_bin = arecord_bin
        self._amixer_bin = amixer_bin

        self._stop_event = threading.Event()
        self._proc: subprocess.Popen[bytes] | None = None
        self._proc_lock = threading.Lock()
        self._reader_task: asyncio.Task[None] | None = None
        self._active_device: CaptureDevice | None = None

    @property
    def is_running(self) -> bool:
        return self._reader_task is not None and not self._reader_task.done()

    @property
    def active_device(self) -> CaptureDevice | None:
        return self._active_device

    async def start(self, device: CaptureDevice, gain_step: int = 10) -> None:
        if self.is_running and self._active_device == device:
            return
        await self.stop()
        self._stop_event.clear()
        self._active_device = device
        loop = asyncio.get_running_loop()
        self._reader_task = asyncio.create_task(
            self._supervise_device(loop, device, gain_step),
            name="alsa-capture-reader",
        )

    async def stop(self) -> None:
        self._stop_event.set()
        with self._proc_lock:
            proc = self._proc
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
            except OSError:
                pass
        if self._reader_task is not None:
            try:
                await self._reader_task
            except asyncio.CancelledError:
                pass
            self._reader_task = None
        self._active_device = None

    async def _supervise_device(
        self,
        loop: asyncio.AbstractEventLoop,
        device: CaptureDevice,
        gain_step: int,
    ) -> None:
        queue: asyncio.Queue[FrameMetrics | None] = asyncio.Queue(maxsize=16)

        def worker() -> None:
            pin_alsa_gain(device.card_id, volume_step=gain_step, amixer_bin=self._amixer_bin)
            self._processor.reset()
            bps = bytes_per_sample(device.native_format)
            chunk_bytes = int(device.sample_rate * 2) * device.channels * bps
            raw_buf = bytearray(chunk_bytes)
            cmd = [
                self._arecord_bin,
                "-D",
                device.alsa_device,
                "-f",
                device.native_format,
                "-c",
                str(device.channels),
                "-r",
                str(device.sample_rate),
                "-t",
                "raw",
                "-q",
            ]
            proc: subprocess.Popen[bytes] | None = None
            dropped_unexpectedly = False
            try:
                proc = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    bufsize=0,
                )
                with self._proc_lock:
                    self._proc = proc
                assert proc.stdout is not None
                raw_stdout = (
                    proc.stdout
                    if isinstance(proc.stdout, io.RawIOBase)
                    else proc.stdout.raw  # type: ignore[attr-defined]
                )
                while not self._stop_event.is_set():
                    ok = read_exact_into(raw_stdout, raw_buf)
                    if not ok:
                        if not self._stop_event.is_set():
                            dropped_unexpectedly = True
                        break
                    if self._stop_event.is_set():
                        raw_buf[:] = b"\x00" * len(raw_buf)
                        break
                    metrics = self._processor.process_pcm_chunk(
                        raw_buf,
                        sample_format=device.native_format,
                        channels=device.channels,
                        ts=(int(time.time()) // 2) * 2,
                    )
                    loop.call_soon_threadsafe(_enqueue_latest, queue, metrics)
            except OSError:
                if not self._stop_event.is_set():
                    dropped_unexpectedly = True
            finally:
                if len(raw_buf) > 0:
                    raw_buf[:] = b"\x00" * len(raw_buf)
                with self._proc_lock:
                    self._proc = None
                if proc is not None:
                    _terminate_process(proc)
                self._processor.reset()
                if dropped_unexpectedly:
                    loop.call_soon_threadsafe(self._on_stream_drop)
                loop.call_soon_threadsafe(_enqueue_sentinel, queue)

        worker_future = loop.run_in_executor(None, worker)
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                if not self._stop_event.is_set():
                    await self._on_frame(item)
        finally:
            self._stop_event.set()
            await asyncio.wrap_future(worker_future)


def _enqueue_latest(queue: asyncio.Queue[FrameMetrics | None], item: FrameMetrics) -> None:
    if queue.full():
        try:
            dropped = queue.get_nowait()
            if dropped is None:
                queue.put_nowait(None)
                return
        except asyncio.QueueEmpty:
            pass
    queue.put_nowait(item)


def _enqueue_sentinel(queue: asyncio.Queue[FrameMetrics | None]) -> None:
    if queue.full():
        try:
            queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
    queue.put_nowait(None)
