import asyncio
from pathlib import Path
import stat

import pytest

from mk_noise.alsa import (
    AlsaCaptureStream,
    CaptureDevice,
    discover_capture_devices,
    resolve_capture_device,
)
from mk_noise.dsp import AcousticProcessor, FrameMetrics


def _write_fake_proc_asound(root: Path, include_yeti: bool = True) -> Path:
    proc = root / "asound"
    proc.mkdir(parents=True)
    cards_lines = [
        " 0 [Generic        ]: HDA-Intel - HD-Audio Generic",
        "                      HD-Audio Generic at 0xb45c8000 irq 164",
        " 1 [Generic_1      ]: HDA-Intel - HD-Audio Generic",
        "                      HD-Audio Generic at 0xb45c0000 irq 165",
    ]
    if include_yeti:
        cards_lines.extend(
            [
                " 3 [X              ]: USB-Audio - Yeti X",
                "                      Blue Microphones Yeti X at usb-0000:c5:00.0-1, full speed",
            ]
        )
    cards_lines.extend(
        [
            " 4 [J380           ]: USB-Audio - Jabra Link 380",
            "                      Jabra Link 380 at usb-0000:c5:00.3-1.1, full speed",
        ]
    )
    (proc / "cards").write_text("\n".join(cards_lines) + "\n", encoding="utf-8")

    # Card 0: HDMI playback only (no pcm*c, no Capture: in stream0)
    c0 = proc / "card0"
    c0.mkdir()
    (c0 / "pcm3p").mkdir()

    # Card 1: Analog capture via pcm0c
    c1 = proc / "card1"
    c1.mkdir()
    (c1 / "pcm0c").mkdir()

    if include_yeti:
        c3 = proc / "card3"
        c3.mkdir()
        (c3 / "usbid").write_text("046d:0aaf\n", encoding="utf-8")
        (c3 / "stream0").write_text(
            "Blue Microphones Yeti X\n\nCapture:\n  Status: Stop\n  Interface 2\n    Altset 1\n"
            "    Format: S24_3LE\n    Channels: 2\n    Rates: 44100, 48000\n",
            encoding="utf-8",
        )

    c4 = proc / "card4"
    c4.mkdir()
    (c4 / "usbid").write_text("0b0e:24c9\n", encoding="utf-8")
    (c4 / "stream0").write_text(
        "Jabra Link 380\n\nCapture:\n  Status: Stop\n  Interface 2\n    Altset 1\n"
        "    Format: S16_LE\n    Channels: 1\n    Rates: 16000\n",
        encoding="utf-8",
    )
    return proc


def test_alsa_discovery_and_auto_yeti_selection(tmp_path: Path) -> None:
    proc = _write_fake_proc_asound(tmp_path, include_yeti=True)
    devices = discover_capture_devices(proc_asound=proc)
    card_ids = [d.card_id for d in devices]
    assert "Generic" not in card_ids
    assert card_ids == ["Generic_1", "X", "J380"]

    auto_dev = resolve_capture_device("auto", devices=devices)
    assert auto_dev is not None
    assert auto_dev.is_yeti_x is True
    assert auto_dev.card_name == "Yeti X"
    assert auto_dev.alsa_device == "hw:CARD=X,DEV=0"
    assert auto_dev.native_format == "S24_3LE"
    assert auto_dev.channels == 2
    assert auto_dev.sample_rate == 48000

    fallback_dev = resolve_capture_device("plughw:CARD=Generic_1,DEV=0", devices=devices)
    assert fallback_dev is not None
    assert fallback_dev.alsa_device == "plughw:CARD=Generic_1,DEV=0"
    assert fallback_dev.native_format == "S16_LE"
    assert fallback_dev.sample_rate == 48000

    proc_unplugged = _write_fake_proc_asound(tmp_path / "unplugged", include_yeti=False)
    unplugged_devices = discover_capture_devices(proc_asound=proc_unplugged)
    assert resolve_capture_device("auto", devices=unplugged_devices) is None


@pytest.mark.asyncio
async def test_alsa_capture_stream_reads_2s_chunk_and_detects_usb_eof(tmp_path: Path) -> None:
    fake_arecord = tmp_path / "fake_arecord.py"
    # Emit one 2.0-second stereo S16_LE chunk at 8000 Hz (8000 * 2 * 2 * 2 = 64000 bytes) then exit (simulating USB unplug).
    fake_arecord.write_text(
        "#!/usr/bin/env python3\n"
        "import sys\n"
        "sys.stdout.buffer.write(b'\\x00\\x10' * 32000)\n"
        "sys.stdout.buffer.flush()\n",
        encoding="utf-8",
    )
    fake_arecord.chmod(fake_arecord.stat().st_mode | stat.S_IEXEC)

    fake_amixer = tmp_path / "fake_amixer.sh"
    fake_amixer.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    fake_amixer.chmod(fake_amixer.stat().st_mode | stat.S_IEXEC)

    frames: list[FrameMetrics] = []
    dropped_event = asyncio.Event()

    async def on_frame(m: FrameMetrics) -> None:
        frames.append(m)

    stream = AlsaCaptureStream(
        processor=AcousticProcessor(sample_rate=8000),
        on_frame=on_frame,
        on_stream_drop=dropped_event.set,
        arecord_bin=str(fake_arecord),
        amixer_bin=str(fake_amixer),
    )
    dev = CaptureDevice(
        card_num=3,
        card_id="X",
        card_name="Yeti X",
        long_name="Blue Microphones Yeti X",
        alsa_device="hw:CARD=X,DEV=0",
        native_format="S16_LE",
        channels=2,
        sample_rate=8000,
        is_yeti_x=True,
    )
    await stream.start(dev, gain_step=10)
    await asyncio.wait_for(dropped_event.wait(), timeout=3.0)
    await stream.stop()

    assert len(frames) == 1
    assert stream.is_running is False
