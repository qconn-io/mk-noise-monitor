"""Volatile-memory acoustic DSP: IEC 61672-1 A-weighting, 125ms Fast peak, and 200-1000Hz speech band."""

from collections.abc import Sequence
from dataclasses import dataclass
import math
import time
from typing import Literal

import numpy as np
import scipy.signal

DEFAULT_DBFS_OFFSET = 94.0
ENERGY_FLOOR = 1e-12

SampleFormat = Literal["S24_3LE", "S16_LE", "S32_LE"]


@dataclass(frozen=True, slots=True)
class FrameMetrics:
    ts: int
    laeq: float
    lafmax: float
    leq_speech: float


def bytes_per_sample(sample_format: SampleFormat) -> int:
    if sample_format == "S24_3LE":
        return 3
    if sample_format == "S16_LE":
        return 2
    if sample_format == "S32_LE":
        return 4
    raise ValueError(f"Unsupported sample format: {sample_format}")


def unpack_pcm_and_scrub(
    raw_buf: bytearray,
    sample_format: SampleFormat,
    channels: int,
) -> np.ndarray:
    """Decode signed little-endian PCM to 1D mono float64 in [-1, 1) and zero raw_buf in place."""
    if not isinstance(raw_buf, bytearray):
        raise TypeError("raw_buf must be a mutable bytearray for in-place § 201 StGB scrubbing")
    try:
        if channels < 1:
            raise ValueError(f"channels must be >= 1, got {channels}")
        bps = bytes_per_sample(sample_format)
        frame_bytes = bps * channels
        if len(raw_buf) == 0 or (len(raw_buf) % frame_bytes) != 0:
            raise ValueError(
                f"Buffer length {len(raw_buf)} is not a non-zero multiple of frame size {frame_bytes}"
            )

        if sample_format == "S24_3LE":
            u8 = np.frombuffer(raw_buf, dtype=np.uint8).reshape(-1, 3)
            b0 = u8[:, 0].astype(np.int32)
            b1 = u8[:, 1].astype(np.int32)
            b2 = u8[:, 2].view(np.int8).astype(np.int32)
            pcm_i32 = b0 | (b1 << 8) | (b2 << 16)
            try:
                mono = pcm_i32.reshape(-1, channels).mean(axis=1, dtype=np.float64) * (
                    1.0 / float(1 << 23)
                )
            finally:
                pcm_i32.fill(0)
                b0.fill(0)
                b1.fill(0)
                b2.fill(0)
            return mono

        if sample_format == "S16_LE":
            pcm_i16 = np.frombuffer(raw_buf, dtype="<i2")
            return pcm_i16.reshape(-1, channels).mean(axis=1, dtype=np.float64) * (
                1.0 / float(1 << 15)
            )

        if sample_format == "S32_LE":
            pcm_s32 = np.frombuffer(raw_buf, dtype="<i4")
            return pcm_s32.reshape(-1, channels).mean(axis=1, dtype=np.float64) * (
                1.0 / float(1 << 31)
            )

        raise ValueError(f"Unsupported sample format: {sample_format}")
    finally:
        # § 201 StGB invariant: zero raw PCM bytes in place before returning or propagating errors.
        if len(raw_buf) > 0:
            np.frombuffer(raw_buf, dtype=np.uint8).fill(0)


def design_a_weighting_sos(sample_rate: int = 48000) -> np.ndarray:
    """Design IEC 61672-1 digital A-weighting SOS normalized to 0.00 dB at 1,000 Hz."""
    f1 = 20.598997
    f2 = 107.65265
    f3 = 737.86223
    f4 = 12194.217
    w1 = 2.0 * math.pi * f1
    w2 = 2.0 * math.pi * f2
    w3 = 2.0 * math.pi * f3
    w4 = 2.0 * math.pi * f4

    zeros = np.array([0.0, 0.0, 0.0, 0.0], dtype=np.float64)
    poles = np.array([-w1, -w1, -w2, -w3, -w4, -w4], dtype=np.float64)
    analog_gain = (w4**2) * (10.0 ** (2.0 / 20.0))

    zd, pd, kd = scipy.signal.bilinear_zpk(zeros, poles, analog_gain, fs=sample_rate)
    sos = scipy.signal.zpk2sos(zd, pd, kd)
    _, h_1k = scipy.signal.sosfreqz(sos, worN=[1000.0], fs=sample_rate)
    sos[0, :3] /= float(np.abs(h_1k[0]))
    return sos


def design_speech_bandpass_sos(sample_rate: int = 48000) -> np.ndarray:
    """Design 4th-order Butterworth 200-1,000 Hz speech/vocal fundamental bandpass SOS."""
    return scipy.signal.butter(
        4,
        [200.0, 1000.0],
        btype="bandpass",
        fs=sample_rate,
        output="sos",
    )


def energy_avg_db(values: Sequence[float]) -> float:
    """Compute logarithmic energy-equivalent average 10 * log10(mean(10^(L_i / 10)))."""
    if not values:
        raise ValueError("energy_avg_db requires at least one decibel reading")
    arr = np.asarray(values, dtype=np.float64)
    mean_energy = float(np.mean(np.power(10.0, arr / 10.0)))
    return 10.0 * math.log10(max(mean_energy, ENERGY_FLOOR))


class AcousticProcessor:
    """Stateful streaming filter bank producing 3 scalar levels per 2-second block."""

    def __init__(self, sample_rate: int = 48000, calibration_offset_db: float = 0.0) -> None:
        if sample_rate <= 4000:
            raise ValueError(f"sample_rate must exceed 4000 Hz, got {sample_rate}")
        self.sample_rate = sample_rate
        self.calibration_offset_db = float(calibration_offset_db)

        self.sos_a = design_a_weighting_sos(sample_rate)
        self.sos_speech = design_speech_bandpass_sos(sample_rate)

        tau = 0.125
        alpha = 1.0 - math.exp(-1.0 / (tau * float(sample_rate)))
        self._fast_b = np.array([alpha], dtype=np.float64)
        self._fast_a = np.array([1.0, -(1.0 - alpha)], dtype=np.float64)

        self._zi_a = np.zeros((self.sos_a.shape[0], 2), dtype=np.float64)
        self._zi_speech = np.zeros((self.sos_speech.shape[0], 2), dtype=np.float64)
        self._zi_fast = np.zeros(1, dtype=np.float64)

    @property
    def total_offset_db(self) -> float:
        return DEFAULT_DBFS_OFFSET + self.calibration_offset_db

    def reset(self) -> None:
        self._zi_a.fill(0.0)
        self._zi_speech.fill(0.0)
        self._zi_fast.fill(0.0)

    def process_samples(self, mono: np.ndarray, ts: int | None = None) -> FrameMetrics:
        if mono.ndim != 1 or mono.size == 0:
            raise ValueError("mono must be a non-empty 1D float array")
        x_a, self._zi_a = scipy.signal.sosfilt(self.sos_a, mono, zi=self._zi_a)
        energy_a = x_a * x_a
        y_fast, self._zi_fast = scipy.signal.lfilter(
            self._fast_b,
            self._fast_a,
            energy_a,
            zi=self._zi_fast,
        )
        x_speech, self._zi_speech = scipy.signal.sosfilt(
            self.sos_speech,
            mono,
            zi=self._zi_speech,
        )
        energy_speech = x_speech * x_speech
        try:
            offset = self.total_offset_db
            laeq = 10.0 * math.log10(max(float(np.mean(energy_a)), ENERGY_FLOOR)) + offset
            lafmax = 10.0 * math.log10(max(float(np.max(y_fast)), ENERGY_FLOOR)) + offset
            leq_speech = (
                10.0 * math.log10(max(float(np.mean(energy_speech)), ENERGY_FLOOR)) + offset
            )
        finally:
            x_a.fill(0.0)
            energy_a.fill(0.0)
            y_fast.fill(0.0)
            x_speech.fill(0.0)
            energy_speech.fill(0.0)

        frame_ts = int(time.time()) if ts is None else int(ts)
        return FrameMetrics(
            ts=frame_ts,
            laeq=round(laeq, 2),
            lafmax=round(lafmax, 2),
            leq_speech=round(leq_speech, 2),
        )

    def process_pcm_chunk(
        self,
        raw_buf: bytearray,
        sample_format: SampleFormat = "S24_3LE",
        channels: int = 2,
        ts: int | None = None,
    ) -> FrameMetrics:
        mono = unpack_pcm_and_scrub(raw_buf, sample_format=sample_format, channels=channels)
        try:
            return self.process_samples(mono, ts=ts)
        finally:
            mono.fill(0.0)
