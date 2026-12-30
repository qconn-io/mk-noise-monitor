"""Local SQLite WAL persistence, chmod 0600 operator config, 1m logarithmic rollups, and private CSV export."""

from collections.abc import Sequence
import csv
from dataclasses import asdict, dataclass
import datetime
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import time
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np

from mk_noise.dsp import FrameMetrics, energy_avg_db
from mk_noise.schedule import (
    BERLIN_TZ,
    CaptureWindow,
    PrivateCourseSlot,
    PublicCourseSlot,
    anonymize_category,
    compute_capture_windows,
)
from mk_noise.state import OperatorMode

DEFAULT_SCHEDULE_URL = ""


def default_data_dir() -> Path:
    env_override = os.environ.get("MK_NOISE_DATA_DIR")
    if env_override:
        return Path(env_override).expanduser()
    return Path.home() / ".local" / "share" / "mk-noise-monitor"


@dataclass(slots=True)
class DaemonConfig:
    api_url: str = ""
    ingest_token: str = ""
    schedule_url: str = DEFAULT_SCHEDULE_URL
    selected_device: str = "auto"
    alsa_gain_step: int = 10
    calibration_offset_db: float = 0.0
    calibrated: bool = False
    hardware_floor_dba: float = 29.5
    operator_mode: str = "AUTO"
    auto_pause_on_call: bool = True
    control_port: int = 8765

    def parsed_mode(self) -> OperatorMode:
        try:
            return OperatorMode(self.operator_mode.upper())
        except ValueError:
            return OperatorMode.AUTO

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> "DaemonConfig":
        mode_raw = str(raw.get("operator_mode", "AUTO")).upper()
        if mode_raw not in ("AUTO", "MANUAL_ON", "MANUAL_OFF"):
            mode_raw = "AUTO"
        return cls(
            api_url=str(raw.get("api_url", "")),
            ingest_token=str(raw.get("ingest_token", "")),
            schedule_url=str(raw.get("schedule_url", DEFAULT_SCHEDULE_URL)),
            selected_device=str(raw.get("selected_device", "auto")),
            alsa_gain_step=int(raw.get("alsa_gain_step", 10)),
            calibration_offset_db=float(raw.get("calibration_offset_db", 0.0)),
            calibrated=bool(raw.get("calibrated", False)),
            hardware_floor_dba=float(raw.get("hardware_floor_dba", 29.5)),
            operator_mode=mode_raw,
            auto_pause_on_call=bool(raw.get("auto_pause_on_call", True)),
            control_port=int(raw.get("control_port", 8765)),
        )


def load_config(data_dir: Path | None = None) -> DaemonConfig:
    base = default_data_dir() if data_dir is None else data_dir
    cfg_path = base / "config.json"
    if not cfg_path.is_file():
        cfg = DaemonConfig()
        save_config(cfg, base)
        return cfg
    raw = json.loads(cfg_path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        return DaemonConfig()
    return DaemonConfig.from_dict(raw)


def save_config(config: DaemonConfig, data_dir: Path | None = None) -> Path:
    base = default_data_dir() if data_dir is None else data_dir
    base.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(base, 0o700)
    except OSError:
        pass

    cfg_path = base / "config.json"
    payload = json.dumps(asdict(config), indent=2, sort_keys=False) + "\n"

    fd, tmp_name = tempfile.mkstemp(prefix=".config.", suffix=".tmp", dir=str(base))
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, cfg_path)
        os.chmod(cfg_path, 0o600)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return cfg_path


@dataclass(frozen=True, slots=True)
class MinuteRollup:
    minute_ts: int
    laeq: float
    lafmax: float
    leq_speech: float
    sample_count: int


SCHEMA_SQL = """
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;

CREATE TABLE IF NOT EXISTS samples_2s (
    ts INTEGER PRIMARY KEY,
    laeq REAL NOT NULL,
    lafmax REAL NOT NULL,
    leq_speech REAL NOT NULL,
    leq_high REAL NOT NULL DEFAULT 0.0,
    is_local_transient INTEGER NOT NULL DEFAULT 0,
    uploaded INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rollups_1m (
    minute_ts INTEGER PRIMARY KEY,
    laeq REAL NOT NULL,
    lafmax REAL NOT NULL,
    leq_speech REAL NOT NULL,
    sample_count INTEGER NOT NULL,
    uploaded INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS courses_private (
    slot_id TEXT PRIMARY KEY,
    start_ts INTEGER NOT NULL,
    end_ts INTEGER NOT NULL,
    raw_title TEXT NOT NULL,
    raw_category TEXT NOT NULL,
    public_category TEXT NOT NULL,
    uploaded INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_samples_2s_uploaded ON samples_2s(uploaded, ts);
CREATE INDEX IF NOT EXISTS idx_rollups_1m_uploaded ON rollups_1m(uploaded, minute_ts);
CREATE INDEX IF NOT EXISTS idx_courses_private_uploaded ON courses_private(uploaded, start_ts);
CREATE INDEX IF NOT EXISTS idx_courses_private_time ON courses_private(start_ts, end_ts);
"""


class LocalStore:
    """Single-owner SQLite WAL persistence with automatic 1-minute logarithmic rollup finalization."""

    def __init__(self, db_path: Path, now_ts: int | None = None) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(str(self.db_path), timeout=10.0)
        self._conn.row_factory = sqlite3.Row
        self._conn.executescript(SCHEMA_SQL)
        self._migrate_samples_2s_columns()
        self._open_minute_ts: int | None = None
        self.recover_unfinalized_minutes(now_ts=now_ts)

    def _migrate_samples_2s_columns(self) -> None:
        cols = {
            str(row["name"])
            for row in self._conn.execute("PRAGMA table_info(samples_2s)").fetchall()
        }
        altered = False
        if "leq_high" not in cols:
            self._conn.execute(
                "ALTER TABLE samples_2s ADD COLUMN leq_high REAL NOT NULL DEFAULT 0.0"
            )
            altered = True
        if "is_local_transient" not in cols:
            self._conn.execute(
                "ALTER TABLE samples_2s ADD COLUMN is_local_transient INTEGER NOT NULL DEFAULT 0"
            )
            altered = True
        if altered:
            self._conn.commit()

    def recover_unfinalized_minutes(self, now_ts: int | None = None) -> int:
        ref_minute = ((int(time.time()) if now_ts is None else int(now_ts)) // 60) * 60
        rows = self._conn.execute(
            """
            SELECT (s.ts / 60) * 60 AS m_ts, COUNT(*) AS cnt, r.sample_count AS r_cnt
            FROM samples_2s s
            LEFT JOIN rollups_1m r ON r.minute_ts = (s.ts / 60) * 60
            WHERE (s.ts / 60) * 60 < ? AND s.is_local_transient = 0
            GROUP BY m_ts
            HAVING r_cnt IS NULL OR r_cnt < cnt
            ORDER BY m_ts ASC
            """,
            (ref_minute,),
        ).fetchall()
        for row in rows:
            self.finalize_minute(int(row["m_ts"]))
        return len(rows)

    def close(self) -> None:
        self.flush_open_minute()
        self._conn.close()

    def record_sample(self, frame: FrameMetrics) -> MinuteRollup | None:
        minute_ts = (int(frame.ts) // 60) * 60
        finalized: MinuteRollup | None = None

        if self._open_minute_ts is not None and minute_ts != self._open_minute_ts:
            finalized = self.finalize_minute(self._open_minute_ts)

        transient_flag = 1 if frame.is_local_transient else 0
        uploaded_flag = 1 if frame.is_local_transient else 0
        self._conn.execute(
            """
            INSERT OR REPLACE INTO samples_2s
                (ts, laeq, lafmax, leq_speech, leq_high, is_local_transient, uploaded)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                int(frame.ts),
                float(frame.laeq),
                float(frame.lafmax),
                float(frame.leq_speech),
                float(frame.leq_high),
                transient_flag,
                uploaded_flag,
            ),
        )
        self._conn.commit()
        self._open_minute_ts = minute_ts
        return finalized

    def flush_open_minute(self) -> MinuteRollup | None:
        if self._open_minute_ts is None:
            return None
        target = self._open_minute_ts
        self._open_minute_ts = None
        return self.finalize_minute(target)

    def finalize_minute(self, minute_ts: int) -> MinuteRollup | None:
        aligned = (int(minute_ts) // 60) * 60
        rows = self._conn.execute(
            """
            SELECT ts, laeq, lafmax, leq_speech, is_local_transient
            FROM samples_2s
            WHERE ts >= ? AND ts < ?
            ORDER BY ts ASC
            """,
            (aligned, aligned + 60),
        ).fetchall()
        if not rows:
            return None

        clean_rows = [r for r in rows if int(r["is_local_transient"]) == 0]
        if len(clean_rows) >= 5:
            spike_filtered: list[sqlite3.Row] = []
            for idx, row in enumerate(clean_rows):
                if 0 < idx < (len(clean_rows) - 1):
                    curr_laeq = float(row["laeq"])
                    prev_laeq = float(clean_rows[idx - 1]["laeq"])
                    next_laeq = float(clean_rows[idx + 1]["laeq"])
                    if (curr_laeq - prev_laeq) >= 6.5 and (curr_laeq - next_laeq) >= 6.5:
                        continue
                spike_filtered.append(row)
            clean_rows = spike_filtered

        if not clean_rows:
            self._conn.execute(
                "DELETE FROM rollups_1m WHERE minute_ts = ? AND uploaded = 0",
                (aligned,),
            )
            self._conn.commit()
            return None

        laeq = round(energy_avg_db([float(r["laeq"]) for r in clean_rows]), 2)
        lafmax = round(max(float(r["lafmax"]) for r in clean_rows), 2)
        leq_speech = round(energy_avg_db([float(r["leq_speech"]) for r in clean_rows]), 2)
        count = len(clean_rows)

        existing = self._conn.execute(
            """
            SELECT laeq, lafmax, leq_speech, sample_count, uploaded
            FROM rollups_1m
            WHERE minute_ts = ?
            """,
            (aligned,),
        ).fetchone()
        keep_uploaded = (
            1
            if (
                existing is not None
                and int(existing["uploaded"]) == 1
                and float(existing["laeq"]) == laeq
                and float(existing["lafmax"]) == lafmax
                and float(existing["leq_speech"]) == leq_speech
                and int(existing["sample_count"]) == count
            )
            else 0
        )

        self._conn.execute(
            """
            INSERT OR REPLACE INTO rollups_1m (minute_ts, laeq, lafmax, leq_speech, sample_count, uploaded)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (aligned, laeq, lafmax, leq_speech, count, keep_uploaded),
        )
        self._conn.commit()
        return MinuteRollup(
            minute_ts=aligned,
            laeq=laeq,
            lafmax=lafmax,
            leq_speech=leq_speech,
            sample_count=count,
        )

    def upsert_courses(self, slots: Sequence[PrivateCourseSlot]) -> int:
        if not slots:
            return 0
        for slot in slots:
            safe_public = anonymize_category(slot.raw_category, slot.raw_title)
            self._conn.execute(
                """
                INSERT OR REPLACE INTO courses_private
                    (slot_id, start_ts, end_ts, raw_title, raw_category, public_category, uploaded)
                VALUES (?, ?, ?, ?, ?, ?, 0)
                """,
                (
                    slot.slot_id,
                    int(slot.start_ts),
                    int(slot.end_ts),
                    slot.raw_title,
                    slot.raw_category,
                    safe_public,
                ),
            )
        self._conn.commit()
        return len(slots)

    def get_courses_in_range(self, start_ts: int, end_ts: int) -> list[PrivateCourseSlot]:
        rows = self._conn.execute(
            """
            SELECT slot_id, start_ts, end_ts, raw_title, raw_category, public_category
            FROM courses_private
            WHERE end_ts >= ? AND start_ts <= ?
            ORDER BY start_ts ASC, end_ts ASC
            """,
            (int(start_ts), int(end_ts)),
        ).fetchall()
        out: list[PrivateCourseSlot] = []
        for row in rows:
            dt_str = datetime.datetime.fromtimestamp(int(row["start_ts"]), BERLIN_TZ).strftime(
                "%Y-%m-%d"
            )
            pub = anonymize_category(str(row["public_category"]), str(row["raw_title"]))
            if str(row["public_category"]) in (
                "Fitness Session",
                "Pilates Session",
                "Yoga Session",
                "Functional Training",
                "Mindfulness Session",
                "Scheduled Session",
            ):
                pub = row["public_category"]
            out.append(
                PrivateCourseSlot(
                    slot_id=str(row["slot_id"]),
                    date_str=dt_str,
                    start_ts=int(row["start_ts"]),
                    end_ts=int(row["end_ts"]),
                    raw_title=str(row["raw_title"]),
                    raw_category=str(row["raw_category"]),
                    public_category=pub,
                )
            )
        return out

    def get_capture_windows(
        self,
        now_ts: int | None = None,
        lookback_sec: int = 86400,
        lookahead_sec: int = 8 * 86400,
    ) -> list[CaptureWindow]:
        ref = int(time.time()) if now_ts is None else int(now_ts)
        slots = self.get_courses_in_range(ref - lookback_sec, ref + lookahead_sec)
        return compute_capture_windows(slots)

    def fetch_pending_upload(
        self,
        now_ts: int | None = None,
        max_samples: int = 360,
        max_rollups: int = 180,
        max_courses: int = 120,
    ) -> tuple[list[FrameMetrics], list[MinuteRollup], list[PublicCourseSlot]]:
        ref = int(time.time()) if now_ts is None else int(now_ts)
        min_2s_ts = ref - 86400

        # Retire >24h 2-second samples from the upload queue since D1 retains 24h of 2s frames; 1m rollups stay queued forever.
        self._conn.execute(
            "UPDATE samples_2s SET uploaded = 1 WHERE uploaded = 0 AND ts < ?",
            (min_2s_ts,),
        )

        sample_rows = self._conn.execute(
            """
            SELECT ts, laeq, lafmax, leq_speech, leq_high, is_local_transient
            FROM samples_2s
            WHERE uploaded = 0 AND is_local_transient = 0 AND ts >= ?
            ORDER BY ts ASC
            LIMIT ?
            """,
            (min_2s_ts, max_samples),
        ).fetchall()

        rollup_rows = self._conn.execute(
            """
            SELECT minute_ts, laeq, lafmax, leq_speech, sample_count
            FROM rollups_1m
            WHERE uploaded = 0
            ORDER BY minute_ts ASC
            LIMIT ?
            """,
            (max_rollups,),
        ).fetchall()

        course_rows = self._conn.execute(
            """
            SELECT slot_id, start_ts, end_ts, public_category, raw_category, raw_title
            FROM courses_private
            WHERE uploaded = 0
            ORDER BY start_ts ASC
            LIMIT ?
            """,
            (max_courses,),
        ).fetchall()

        samples = [
            FrameMetrics(
                ts=int(r["ts"]),
                laeq=float(r["laeq"]),
                lafmax=float(r["lafmax"]),
                leq_speech=float(r["leq_speech"]),
                leq_high=float(r["leq_high"]),
                is_local_transient=bool(r["is_local_transient"]),
            )
            for r in sample_rows
        ]
        rollups = [
            MinuteRollup(
                minute_ts=int(r["minute_ts"]),
                laeq=float(r["laeq"]),
                lafmax=float(r["lafmax"]),
                leq_speech=float(r["leq_speech"]),
                sample_count=int(r["sample_count"]),
            )
            for r in rollup_rows
        ]
        courses: list[PublicCourseSlot] = []
        for r in course_rows:
            cat = str(r["public_category"])
            if cat not in (
                "Fitness Session",
                "Pilates Session",
                "Yoga Session",
                "Functional Training",
                "Mindfulness Session",
                "Scheduled Session",
            ):
                cat = anonymize_category(str(r["raw_category"]), str(r["raw_title"]))
            courses.append(
                PublicCourseSlot(
                    slot_id=str(r["slot_id"]),
                    start_ts=int(r["start_ts"]),
                    end_ts=int(r["end_ts"]),
                    category=cat,  # type: ignore[arg-type]
                )
            )
        return samples, rollups, courses

    def mark_uploaded(
        self,
        sample_timestamps: Sequence[int],
        rollup_timestamps: Sequence[int],
        course_slot_ids: Sequence[str],
    ) -> None:
        if sample_timestamps:
            self._conn.executemany(
                "UPDATE samples_2s SET uploaded = 1 WHERE ts = ?",
                [(int(ts),) for ts in sample_timestamps],
            )
        if rollup_timestamps:
            self._conn.executemany(
                "UPDATE rollups_1m SET uploaded = 1 WHERE minute_ts = ?",
                [(int(ts),) for ts in rollup_timestamps],
            )
        if course_slot_ids:
            self._conn.executemany(
                "UPDATE courses_private SET uploaded = 1 WHERE slot_id = ?",
                [(str(sid),) for sid in course_slot_ids],
            )
        self._conn.commit()

    def pending_counts(self) -> dict[str, int]:
        s_cnt = int(
            self._conn.execute(
                "SELECT COUNT(*) FROM samples_2s WHERE uploaded = 0 AND is_local_transient = 0"
            ).fetchone()[0]
        )
        r_cnt = int(
            self._conn.execute("SELECT COUNT(*) FROM rollups_1m WHERE uploaded = 0").fetchone()[0]
        )
        c_cnt = int(
            self._conn.execute(
                "SELECT COUNT(*) FROM courses_private WHERE uploaded = 0"
            ).fetchone()[0]
        )
        return {"samples_2s": s_cnt, "rollups_1m": r_cnt, "courses": c_cnt}

    def transient_stats_today(self, now_ts: int | None = None) -> dict[str, int]:
        ref_ts = int(time.time()) if now_ts is None else int(now_ts)
        berlin_now = datetime.datetime.fromtimestamp(ref_ts, BERLIN_TZ)
        berlin_midnight = berlin_now.replace(hour=0, minute=0, second=0, microsecond=0)
        day_start = int(berlin_midnight.timestamp())
        day_end = int((berlin_midnight + datetime.timedelta(days=1)).timestamp())
        row = self._conn.execute(
            """
            SELECT
                COUNT(*) AS total_cnt,
                COALESCE(SUM(CASE WHEN is_local_transient != 0 THEN 1 ELSE 0 END), 0) AS filtered_cnt
            FROM samples_2s
            WHERE ts >= ? AND ts < ?
            """,
            (day_start, day_end),
        ).fetchone()
        return {
            "filtered_frames_today": int(row["filtered_cnt"]) if row is not None else 0,
            "total_frames_today": int(row["total_cnt"]) if row is not None else 0,
        }


def _ta_laerm_indoor_limit_dba(start_ts: int, end_ts: int, tz: ZoneInfo = BERLIN_TZ) -> float:
    start_dt = datetime.datetime.fromtimestamp(start_ts, tz)
    end_dt = datetime.datetime.fromtimestamp(max(start_ts, end_ts - 1), tz)
    for dt in (start_dt, end_dt):
        if dt.hour >= 22 or dt.hour < 6:
            return 25.0
    return 35.0


def export_private_csv(
    db_path: Path,
    out_path: Path,
    days: int = 30,
    now_ts: int | None = None,
) -> int:
    """Export per-course private acoustic summary with raw titles to a local CSV file."""
    if not db_path.is_file():
        raise FileNotFoundError(f"Database not found at {db_path}")

    ref_ts = int(time.time()) if now_ts is None else int(now_ts)
    cutoff_ts = ref_ts - int(days) * 86400

    conn = sqlite3.connect(str(db_path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    try:
        courses = conn.execute(
            """
            SELECT slot_id, start_ts, end_ts, raw_title, public_category
            FROM courses_private
            WHERE end_ts >= ?
            ORDER BY start_ts ASC, end_ts ASC
            """,
            (cutoff_ts,),
        ).fetchall()

        rollups = conn.execute(
            """
            SELECT minute_ts, laeq, lafmax, leq_speech
            FROM rollups_1m
            WHERE minute_ts >= ?
            ORDER BY minute_ts ASC
            """,
            (cutoff_ts - 7 * 86400,),
        ).fetchall()

        all_course_spans = [(int(c["start_ts"]), int(c["end_ts"])) for c in courses]

        def is_inside_any_course(m_ts: int) -> bool:
            for c_start, c_end in all_course_spans:
                if c_start <= m_ts < c_end:
                    return True
            return False

        pause_by_date: dict[str, list[sqlite3.Row]] = {}
        all_pause_rows: list[tuple[int, sqlite3.Row]] = []
        for r in rollups:
            m_ts = int(r["minute_ts"])
            if not is_inside_any_course(m_ts):
                d_str = datetime.datetime.fromtimestamp(m_ts, BERLIN_TZ).strftime("%Y-%m-%d")
                pause_by_date.setdefault(d_str, []).append(r)
                all_pause_rows.append((m_ts, r))

        out_path.parent.mkdir(parents=True, exist_ok=True)
        written = 0
        fieldnames = [
            "date_berlin",
            "time_berlin",
            "raw_title",
            "public_category",
            "sample_minutes",
            "laeq_dba",
            "lafmax_dba",
            "leq_speech_db",
            "pause_laeq_dba",
            "pause_speech_db",
            "speech_delta_db",
            "ta_limit_dba",
            "exceeded",
        ]

        with out_path.open("w", encoding="utf-8", newline="") as csv_file:
            writer = csv.DictWriter(csv_file, fieldnames=fieldnames)
            writer.writeheader()

            for course in courses:
                c_start = int(course["start_ts"])
                c_end = int(course["end_ts"])
                start_dt = datetime.datetime.fromtimestamp(c_start, BERLIN_TZ)
                end_dt = datetime.datetime.fromtimestamp(c_end, BERLIN_TZ)
                date_str = start_dt.strftime("%Y-%m-%d")
                time_str = f"{start_dt.strftime('%H:%M')}-{end_dt.strftime('%H:%M')}"

                c_rollups = [
                    r for r in rollups if c_start <= int(r["minute_ts"]) < c_end
                ]
                if not c_rollups:
                    s_cols = {
                        str(info["name"])
                        for info in conn.execute("PRAGMA table_info(samples_2s)").fetchall()
                    }
                    transient_clause = (
                        " AND is_local_transient = 0" if "is_local_transient" in s_cols else ""
                    )
                    raw_2s = conn.execute(
                        f"""
                        SELECT (ts / 60) * 60 AS m_ts, laeq, lafmax, leq_speech
                        FROM samples_2s
                        WHERE ts >= ? AND ts < ?{transient_clause}
                        ORDER BY ts ASC
                        """,
                        (c_start, c_end),
                    ).fetchall()
                    by_min: dict[int, list[sqlite3.Row]] = {}
                    for s_row in raw_2s:
                        by_min.setdefault(int(s_row["m_ts"]), []).append(s_row)
                    synthesized: list[dict[str, float]] = []
                    for m_ts_key in sorted(by_min):
                        grp = by_min[m_ts_key]
                        synthesized.append(
                            {
                                "laeq": energy_avg_db([float(x["laeq"]) for x in grp]),
                                "lafmax": max(float(x["lafmax"]) for x in grp),
                                "leq_speech": energy_avg_db([float(x["leq_speech"]) for x in grp]),
                            }
                        )
                    sample_minutes = len(synthesized)
                    laeq_vals = [x["laeq"] for x in synthesized]
                    lafmax_vals = [x["lafmax"] for x in synthesized]
                    speech_vals = [x["leq_speech"] for x in synthesized]
                else:
                    sample_minutes = len(c_rollups)
                    laeq_vals = [float(r["laeq"]) for r in c_rollups]
                    lafmax_vals = [float(r["lafmax"]) for r in c_rollups]
                    speech_vals = [float(r["leq_speech"]) for r in c_rollups]

                ta_limit = _ta_laerm_indoor_limit_dba(c_start, c_end)

                if sample_minutes == 0:
                    writer.writerow(
                        {
                            "date_berlin": date_str,
                            "time_berlin": time_str,
                            "raw_title": str(course["raw_title"]),
                            "public_category": str(course["public_category"]),
                            "sample_minutes": 0,
                            "laeq_dba": "",
                            "lafmax_dba": "",
                            "leq_speech_db": "",
                            "pause_laeq_dba": "",
                            "pause_speech_db": "",
                            "speech_delta_db": "",
                            "ta_limit_dba": f"{ta_limit:.1f}",
                            "exceeded": "false",
                        }
                    )
                    written += 1
                    continue

                laeq_dba = round(energy_avg_db(laeq_vals), 2)
                lafmax_dba = round(max(lafmax_vals), 2)
                leq_speech_db = round(energy_avg_db(speech_vals), 2)

                day_pauses = pause_by_date.get(date_str, [])
                if not day_pauses:
                    day_pauses = [
                        r
                        for ts_val, r in all_pause_rows
                        if (c_start - 7 * 86400) <= ts_val <= c_end
                    ]

                if day_pauses:
                    pause_laeq = round(
                        float(np.percentile([float(r["laeq"]) for r in day_pauses], 10)),
                        2,
                    )
                    pause_speech = round(
                        float(np.percentile([float(r["leq_speech"]) for r in day_pauses], 10)),
                        2,
                    )
                    speech_delta_str = f"{(leq_speech_db - pause_speech):.2f}"
                    pause_laeq_str = f"{pause_laeq:.2f}"
                    pause_speech_str = f"{pause_speech:.2f}"
                else:
                    pause_laeq_str = ""
                    pause_speech_str = ""
                    speech_delta_str = ""

                exceeded = (laeq_dba > ta_limit) or (lafmax_dba > (ta_limit + 10.0))

                writer.writerow(
                    {
                        "date_berlin": date_str,
                        "time_berlin": time_str,
                        "raw_title": str(course["raw_title"]),
                        "public_category": str(course["public_category"]),
                        "sample_minutes": sample_minutes,
                        "laeq_dba": f"{laeq_dba:.2f}",
                        "lafmax_dba": f"{lafmax_dba:.2f}",
                        "leq_speech_db": f"{leq_speech_db:.2f}",
                        "pause_laeq_dba": pause_laeq_str,
                        "pause_speech_db": pause_speech_str,
                        "speech_delta_db": speech_delta_str,
                        "ta_limit_dba": f"{ta_limit:.1f}",
                        "exceeded": "true" if exceeded else "false",
                    }
                )
                written += 1

        return written
    finally:
        conn.close()
