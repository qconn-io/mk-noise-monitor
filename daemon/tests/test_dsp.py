import math
from pathlib import Path

import numpy as np
import pytest
import scipy.signal

from mk_noise.dsp import (
    DEFAULT_DBFS_OFFSET,
    AcousticProcessor,
    design_a_weighting_sos,
    design_high_bandpass_sos,
    design_speech_bandpass_sos,
    energy_avg_db,
    unpack_pcm_and_scrub,
)
from mk_noise.storage import LocalStore


def _pack_s24_3le(samples_i32: np.ndarray) -> bytearray:
    clipped = np.clip(samples_i32, -(1 << 23), (1 << 23) - 1).astype("<i4")
    raw_bytes = clipped.view(np.uint8).reshape(-1, 4)[:, :3].tobytes()
    return bytearray(raw_bytes)


@pytest.mark.parametrize(
    ("freq_hz", "expected_db", "tol_db"),
    [
        (1000.0, 0.0, 0.05),
        (250.0, -8.6, 0.2),
        (63.0, -26.2, 0.3),
        (4000.0, 1.0, 0.2),
    ],
)
def test_iec_61672_a_weighting_frequency_response(
    freq_hz: float,
    expected_db: float,
    tol_db: float,
) -> None:
    fs = 48000
    sos = design_a_weighting_sos(fs)
    _, h = scipy.signal.sosfreqz(sos, worN=[freq_hz], fs=fs)
    gain_db = 20.0 * math.log10(float(np.abs(h[0])))
    assert gain_db == pytest.approx(expected_db, abs=tol_db)

    proc = AcousticProcessor(sample_rate=fs, calibration_offset_db=0.0)
    t = np.arange(0, fs * 4, dtype=np.float64) / fs
    amp = math.sqrt(2.0) * (10.0 ** (-30.0 / 20.0))
    tone = amp * np.sin(2.0 * math.pi * freq_hz * t)
    proc.process_samples(tone[: fs * 2], ts=1000)
    steady = proc.process_samples(tone[fs * 2 :], ts=1002)
    expected_laeq = (DEFAULT_DBFS_OFFSET - 30.0) + expected_db
    assert steady.laeq == pytest.approx(expected_laeq, abs=tol_db)


def test_dbfs_offset_and_calibration_offset() -> None:
    fs = 48000
    t = np.arange(0, fs * 4, dtype=np.float64) / fs
    # RMS = 10^(-60/20) = 1e-3 (-60 dBFS) -> 94.0 - 60.0 = 34.0 dB uncalibrated.
    amp = math.sqrt(2.0) * 1e-3
    tone_1k = amp * np.sin(2.0 * math.pi * 1000.0 * t)

    proc_uncal = AcousticProcessor(sample_rate=fs, calibration_offset_db=0.0)
    proc_uncal.process_samples(tone_1k[: fs * 2], ts=10)
    m_uncal = proc_uncal.process_samples(tone_1k[fs * 2 :], ts=12)
    assert m_uncal.laeq == pytest.approx(34.0, abs=0.05)

    proc_cal = AcousticProcessor(sample_rate=fs, calibration_offset_db=-2.5)
    proc_cal.process_samples(tone_1k[: fs * 2], ts=10)
    m_cal = proc_cal.process_samples(tone_1k[fs * 2 :], ts=12)
    assert m_cal.laeq == pytest.approx(31.5, abs=0.05)


def test_speech_bandpass_200_to_1000_hz_response() -> None:
    fs = 48000
    sos = design_speech_bandpass_sos(fs)
    _, h = scipy.signal.sosfreqz(sos, worN=[50.0, 200.0, 500.0, 1000.0, 4000.0], fs=fs)
    gains_db = [20.0 * math.log10(max(float(np.abs(v)), 1e-12)) for v in h]

    assert gains_db[0] < -35.0
    assert gains_db[1] == pytest.approx(-3.01, abs=0.15)
    assert gains_db[2] == pytest.approx(0.0, abs=0.05)
    assert gains_db[3] == pytest.approx(-3.01, abs=0.15)
    assert gains_db[4] < -40.0


def test_continuous_filter_state_across_2s_blocks_and_fast_125ms_peak() -> None:
    fs = 48000
    t = np.arange(0, fs * 6, dtype=np.float64) / fs
    signal = 0.05 * np.sin(2.0 * math.pi * 440.0 * t)

    chunked = AcousticProcessor(sample_rate=fs)
    for idx in range(2):
        chunked.process_samples(signal[idx * fs * 2 : (idx + 1) * fs * 2], ts=idx * 2)
    last_chunked = chunked.process_samples(signal[4 * fs : 6 * fs], ts=4)

    single = AcousticProcessor(sample_rate=fs)
    single.process_samples(signal[: 4 * fs], ts=0)
    last_single = single.process_samples(signal[4 * fs : 6 * fs], ts=4)
    assert last_chunked == last_single

    burst_proc = AcousticProcessor(sample_rate=fs)
    block = np.zeros(fs * 2, dtype=np.float64)
    burst_len = int(0.125 * fs)
    t_burst = np.arange(burst_len, dtype=np.float64) / fs
    amp = math.sqrt(2.0) * 1e-2
    block[fs : fs + burst_len] = amp * np.sin(2.0 * math.pi * 1000.0 * t_burst)
    burst_metrics = burst_proc.process_samples(block, ts=100)

    # A 125 ms burst of 54.0 dB steady tone reaches (1 - 1/e) = -1.99 dB on Fast 125ms, while 2s LAeq is 10*log10(0.125/2) = -12.04 dB lower.
    assert burst_metrics.lafmax == pytest.approx(54.0 + 10.0 * math.log10(1.0 - math.exp(-1.0)), abs=0.2)
    assert burst_metrics.laeq == pytest.approx(54.0 + 10.0 * math.log10(0.125 / 2.0), abs=0.2)
    assert burst_metrics.lafmax > burst_metrics.laeq + 9.5


def test_s24_3le_unpacking_and_in_place_zero_scrub() -> None:
    # Stereo frames: (0, 0), (+8388607, -8388608), (-1, +1), (+4194304, +4194304)
    stereo_i32 = np.array(
        [0, 0, 8388607, -8388608, -1, 1, 4194304, 4194304],
        dtype=np.int32,
    )
    raw_buf = _pack_s24_3le(stereo_i32)
    assert any(b != 0 for b in raw_buf)

    mono = unpack_pcm_and_scrub(raw_buf, sample_format="S24_3LE", channels=2)
    assert all(b == 0 for b in raw_buf)
    assert mono.shape == (4,)
    assert mono[0] == pytest.approx(0.0, abs=1e-12)
    assert mono[1] == pytest.approx(-0.5 / float(1 << 23), abs=1e-12)
    assert mono[2] == pytest.approx(0.0, abs=1e-12)
    assert mono[3] == pytest.approx(0.5, abs=1e-9)

    bad_buf = bytearray(b"\x12\x34\x56\x78\x9a")
    with pytest.raises(ValueError):
        unpack_pcm_and_scrub(bad_buf, sample_format="S24_3LE", channels=2)
    assert all(b == 0 for b in bad_buf)


def test_s16_le_and_s32_le_unpack_and_scrub() -> None:
    s16 = np.array([16384, 16384, -32768, -32768], dtype="<i2")
    buf16 = bytearray(s16.tobytes())
    mono16 = unpack_pcm_and_scrub(buf16, sample_format="S16_LE", channels=2)
    assert all(b == 0 for b in buf16)
    assert np.allclose(mono16, [0.5, -1.0])

    s32 = np.array([1 << 30, 1 << 30], dtype="<i4")
    buf32 = bytearray(s32.tobytes())
    mono32 = unpack_pcm_and_scrub(buf32, sample_format="S32_LE", channels=2)
    assert all(b == 0 for b in buf32)
    assert np.allclose(mono32, [0.5])


def test_process_pcm_chunk_scrubs_raw_buffer() -> None:
    fs = 48000
    t = np.arange(0, fs * 2, dtype=np.float64) / fs
    samples = np.round((1 << 20) * np.sin(2.0 * math.pi * 1000.0 * t)).astype(np.int32)
    stereo = np.column_stack([samples, samples]).ravel()
    raw_buf = _pack_s24_3le(stereo)

    proc = AcousticProcessor(sample_rate=fs)
    metrics = proc.process_pcm_chunk(raw_buf, sample_format="S24_3LE", channels=2, ts=2000)
    assert all(b == 0 for b in raw_buf)
    assert metrics.ts == 2000
    assert 70.0 < metrics.laeq < 76.0


def test_energy_avg_db_logarithmic_mean() -> None:
    avg = energy_avg_db([30.0, 40.0])
    assert avg == pytest.approx(37.4036, abs=0.01)
    assert avg != pytest.approx(35.0, abs=1.0)


def test_high_bandpass_1600_to_8000_hz_response() -> None:
    fs = 48000
    sos = design_high_bandpass_sos(fs)
    _, h = scipy.signal.sosfreqz(sos, worN=[400.0, 1600.0, 3500.0, 8000.0, 18000.0], fs=fs)
    gains_db = [20.0 * math.log10(max(float(np.abs(v)), 1e-12)) for v in h]

    assert gains_db[0] < -40.0
    assert gains_db[1] == pytest.approx(-3.01, abs=0.15)
    assert gains_db[2] == pytest.approx(0.0, abs=0.05)
    assert gains_db[3] == pytest.approx(-3.01, abs=0.15)
    assert gains_db[4] < -25.0


def _quiet_room_2s(fs: int, rng: np.random.Generator) -> np.ndarray:
    t = np.arange(fs * 2, dtype=np.float64) / fs
    low_hum = 4.5e-4 * np.sin(2.0 * math.pi * 250.0 * t)
    hiss = rng.normal(0.0, 1.2e-4, size=fs * 2)
    return low_hum + hiss


def test_floor_transmitted_speech_band_is_clean_and_uploaded(tmp_path: Path) -> None:
    fs = 48000
    rng = np.random.default_rng(42)
    proc = AcousticProcessor(sample_rate=fs)
    store = LocalStore(tmp_path / "floor.db", now_ts=1_800_000_000)
    try:
        for idx in range(3):
            proc.process_samples(_quiet_room_2s(fs, rng), ts=1_800_000_000 + idx * 2)

        t = np.arange(fs * 2, dtype=np.float64) / fs
        slab_signal = (
            _quiet_room_2s(fs, rng)
            + 2.8e-3 * np.sin(2.0 * math.pi * 300.0 * t)
            + 2.2e-3 * np.sin(2.0 * math.pi * 700.0 * t)
        )
        m1 = proc.process_samples(slab_signal, ts=1_800_000_060)
        m2 = proc.process_samples(slab_signal, ts=1_800_000_062)

        for frame in (m1, m2):
            assert frame.laeq > 37.0
            assert (frame.lafmax - frame.laeq) < 6.0
            assert (frame.leq_speech - frame.leq_high) > 10.0
            assert frame.is_local_transient is False
            store.record_sample(frame)

        rollup = store.flush_open_minute()
        assert rollup is not None
        assert rollup.sample_count == 2
        assert rollup.laeq == pytest.approx(energy_avg_db([m1.laeq, m2.laeq]), abs=0.05)

        pending_samples, pending_rollups, _ = store.fetch_pending_upload(now_ts=1_800_000_070)
        assert [s.ts for s in pending_samples] == [1_800_000_060, 1_800_000_062]
        assert len(pending_rollups) == 1
        assert pending_rollups[0].minute_ts == 1_800_000_060
    finally:
        store.close()


def test_impulsive_local_bang_is_flagged_and_excluded_from_uploads_and_rollups(
    tmp_path: Path,
) -> None:
    fs = 48000
    rng = np.random.default_rng(7)
    proc = AcousticProcessor(sample_rate=fs)
    store = LocalStore(tmp_path / "impulse.db", now_ts=1_800_001_000)
    try:
        for idx in range(3):
            proc.process_samples(_quiet_room_2s(fs, rng), ts=1_800_001_000 + idx * 2)

        block = _quiet_room_2s(fs, rng)
        burst_samples = int(0.050 * fs)
        t_burst = np.arange(burst_samples, dtype=np.float64) / fs
        broadband_burst = (
            1.6e-2 * np.sin(2.0 * math.pi * 600.0 * t_burst)
            + 1.6e-2 * np.sin(2.0 * math.pi * 1800.0 * t_burst)
            + rng.normal(0.0, 1.2e-2, size=burst_samples)
        )
        block[fs : fs + burst_samples] += broadband_burst

        bang_frame = proc.process_samples(block, ts=1_800_001_080)
        assert (bang_frame.lafmax - bang_frame.laeq) >= 9.0
        assert bang_frame.is_local_transient is True

        store.record_sample(bang_frame)
        rollup_only_transient = store.flush_open_minute()
        assert rollup_only_transient is None

        pending_samples, pending_rollups, _ = store.fetch_pending_upload(now_ts=1_800_001_090)
        assert pending_samples == []
        assert pending_rollups == []

        clean_frame = proc.process_samples(_quiet_room_2s(fs, rng), ts=1_800_001_140)
        assert clean_frame.is_local_transient is False
        store.record_sample(clean_frame)
        bang_frame_2 = proc.process_samples(block, ts=1_800_001_142)
        assert bang_frame_2.is_local_transient is True
        store.record_sample(bang_frame_2)

        mixed_rollup = store.flush_open_minute()
        assert mixed_rollup is not None
        assert mixed_rollup.sample_count == 1
        assert mixed_rollup.laeq == pytest.approx(clean_frame.laeq, abs=0.02)
        assert mixed_rollup.lafmax == pytest.approx(clean_frame.lafmax, abs=0.02)
    finally:
        store.close()


def test_in_room_treble_sound_is_flagged_and_excluded_from_rollups(tmp_path: Path) -> None:
    fs = 48000
    rng = np.random.default_rng(99)
    proc = AcousticProcessor(sample_rate=fs)
    store = LocalStore(tmp_path / "treble.db", now_ts=1_800_002_000)
    try:
        for idx in range(3):
            proc.process_samples(_quiet_room_2s(fs, rng), ts=1_800_002_000 + idx * 2)

        t = np.arange(fs * 2, dtype=np.float64) / fs
        treble_block = (
            _quiet_room_2s(fs, rng)
            + 2.0e-3 * np.sin(2.0 * math.pi * 2500.0 * t)
            + 1.8e-3 * np.sin(2.0 * math.pi * 4000.0 * t)
            + 1.5e-3 * np.sin(2.0 * math.pi * 550.0 * t)
        )
        proc.process_samples(treble_block, ts=1_800_002_058)
        treble_frame = proc.process_samples(treble_block, ts=1_800_002_060)

        assert (treble_frame.lafmax - treble_frame.laeq) < 5.0
        assert treble_frame.leq_high > 35.0
        assert (treble_frame.leq_speech - treble_frame.leq_high) < 3.5
        assert treble_frame.is_local_transient is True

        store.record_sample(treble_frame)
        assert store.flush_open_minute() is None
        pending_samples, pending_rollups, _ = store.fetch_pending_upload(now_ts=1_800_002_070)
        assert pending_samples == []
        assert pending_rollups == []
    finally:
        store.close()
