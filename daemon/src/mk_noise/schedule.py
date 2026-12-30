"""Headless Chrome Urban Sports Club schedule sync, window merging, and strict public anonymizer."""

from collections.abc import Sequence
from dataclasses import dataclass
import datetime
import re
from typing import Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

from playwright.async_api import async_playwright

BERLIN_TZ = ZoneInfo("Europe/Berlin")
TIME_RANGE_RE = re.compile(r"\b(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})\b")

PublicCategory = Literal[
    "Fitness Session",
    "Pilates Session",
    "Yoga Session",
    "Functional Training",
    "Mindfulness Session",
    "Scheduled Session",
]

ALLOWED_PUBLIC_CATEGORIES: frozenset[str] = frozenset(
    {
        "Fitness Session",
        "Pilates Session",
        "Yoga Session",
        "Functional Training",
        "Mindfulness Session",
        "Scheduled Session",
    }
)

PLAN_OR_CTA_TOKENS: frozenset[str] = frozenset(
    {
        "classic",
        "premium",
        "max",
        "essential",
        "small",
        "medium",
        "large",
        "plus",
        "pro",
        "s",
        "m",
        "l",
        "xl",
        "weiter",
        "continue",
        "details",
        "buchen",
        "book",
        "ausgebucht",
        "booked out",
        "warteliste",
        "waitlist",
        "online",
        "vor ort",
        "on-site",
    }
)


@dataclass(frozen=True, slots=True)
class PrivateCourseSlot:
    slot_id: str
    date_str: str
    start_ts: int
    end_ts: int
    raw_title: str
    raw_category: str
    public_category: PublicCategory


@dataclass(frozen=True, slots=True)
class PublicCourseSlot:
    slot_id: str
    start_ts: int
    end_ts: int
    category: PublicCategory


@dataclass(frozen=True, slots=True)
class CaptureWindow:
    start_ts: int
    end_ts: int
    raw_start_ts: int
    raw_end_ts: int
    slot_count: int


def _classify_single_text(text: str) -> PublicCategory | None:
    lowered = text.lower()
    if "pilates" in lowered:
        return "Pilates Session"
    if "yoga" in lowered:
        return "Yoga Session"
    if "functional" in lowered or "bootcamp" in lowered:
        return "Functional Training"
    if "meditation" in lowered or "soundbath" in lowered or "breath" in lowered:
        return "Mindfulness Session"
    if "fitness" in lowered or "sculpt" in lowered or "dance" in lowered:
        return "Fitness Session"
    return None


def anonymize_category(raw_category: str, raw_title: str = "") -> PublicCategory:
    """Map raw schedule metadata strictly onto one of the 6 neutral public categories."""
    if raw_category:
        by_cat = _classify_single_text(raw_category)
        if by_cat is not None:
            return by_cat
    if raw_title:
        by_title = _classify_single_text(raw_title)
        if by_title is not None:
            return by_title
    return "Scheduled Session"


def to_public_course_slot(slot: PrivateCourseSlot) -> PublicCourseSlot:
    cat = slot.public_category
    if cat not in ALLOWED_PUBLIC_CATEGORIES:
        cat = anonymize_category(slot.raw_category, slot.raw_title)
    return PublicCourseSlot(
        slot_id=slot.slot_id,
        start_ts=slot.start_ts,
        end_ts=slot.end_ts,
        category=cat,
    )


def compute_capture_windows(
    slots: Sequence[PrivateCourseSlot | PublicCourseSlot],
    pre_pad_sec: int = 900,
    post_pad_sec: int = 900,
    merge_gap_sec: int = 3600,
) -> list[CaptureWindow]:
    """Pad courses by [-15m, +15m] and merge adjacent courses with raw gap <= 60m."""
    valid = sorted(
        (s for s in slots if s.end_ts > s.start_ts),
        key=lambda s: (s.start_ts, s.end_ts),
    )
    if not valid:
        return []

    merged_raw: list[tuple[int, int, int]] = []
    cur_start = valid[0].start_ts
    cur_end = valid[0].end_ts
    cur_count = 1

    for slot in valid[1:]:
        if (slot.start_ts - cur_end) <= merge_gap_sec:
            cur_end = max(cur_end, slot.end_ts)
            cur_count += 1
        else:
            merged_raw.append((cur_start, cur_end, cur_count))
            cur_start = slot.start_ts
            cur_end = slot.end_ts
            cur_count = 1
    merged_raw.append((cur_start, cur_end, cur_count))

    windows: list[CaptureWindow] = []
    for raw_start, raw_end, count in merged_raw:
        padded_start = raw_start - pre_pad_sec
        padded_end = raw_end + post_pad_sec
        if windows and padded_start <= windows[-1].end_ts:
            prev = windows[-1]
            windows[-1] = CaptureWindow(
                start_ts=prev.start_ts,
                end_ts=max(prev.end_ts, padded_end),
                raw_start_ts=prev.raw_start_ts,
                raw_end_ts=max(prev.raw_end_ts, raw_end),
                slot_count=prev.slot_count + count,
            )
        else:
            windows.append(
                CaptureWindow(
                    start_ts=padded_start,
                    end_ts=padded_end,
                    raw_start_ts=raw_start,
                    raw_end_ts=raw_end,
                    slot_count=count,
                )
            )
    return windows


def evaluate_schedule_window(
    windows: Sequence[CaptureWindow],
    now_ts: int,
) -> tuple[bool, int | None, int | None]:
    """Return (in_window, current_window_end_ts, next_window_start_ts)."""
    in_window = False
    current_end: int | None = None
    next_start: int | None = None

    for win in windows:
        if win.start_ts <= now_ts < win.end_ts:
            in_window = True
            current_end = win.end_ts
        elif win.start_ts > now_ts:
            if next_start is None or win.start_ts < next_start:
                next_start = win.start_ts

    return in_window, current_end, next_start


def build_dated_schedule_url(base_url: str, date_str: str) -> str:
    parts = urlsplit(base_url)
    query_items = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "date"]
    if not any(k == "view" for k, _ in query_items):
        query_items.append(("view", "new"))
    query_items.append(("date", date_str))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query_items), parts.fragment))


def parse_card_entry(
    date_str: str,
    raw_title: str,
    card_text: str,
    ordinal_on_collision: int = 0,
) -> PrivateCourseSlot | None:
    clean_title = " ".join(raw_title.split()).strip()
    if not clean_title:
        return None

    time_match = TIME_RANGE_RE.search(card_text)
    if not time_match:
        return None

    sh, sm, eh, em = (int(g) for g in time_match.groups())
    year, month, day = (int(part) for part in date_str.split("-"))
    start_dt = datetime.datetime(year, month, day, sh, sm, tzinfo=BERLIN_TZ)
    end_dt = datetime.datetime(year, month, day, eh, em, tzinfo=BERLIN_TZ)
    if end_dt <= start_dt:
        end_dt += datetime.timedelta(days=1)

    start_ts = int(start_dt.timestamp())
    end_ts = int(end_dt.timestamp())

    after_time = card_text[time_match.end() :]
    meta_lines: list[str] = []
    for raw_line in after_time.splitlines():
        line = " ".join(raw_line.split()).strip()
        if not line or line == clean_title:
            continue
        if line.lower() in PLAN_OR_CTA_TOKENS:
            break
        meta_lines.append(line)

    raw_category = ""
    for line in reversed(meta_lines):
        if _classify_single_text(line) is not None:
            raw_category = line
            break
    if not raw_category and meta_lines:
        raw_category = meta_lines[-1]

    public_category = anonymize_category(raw_category, clean_title)
    # Neutral timestamp slot_id prevents any venue or course slug from leaking to Cloudflare D1.
    slot_id = (
        f"slot-{start_ts}-{end_ts}"
        if ordinal_on_collision == 0
        else f"slot-{start_ts}-{end_ts}-{ordinal_on_collision}"
    )
    return PrivateCourseSlot(
        slot_id=slot_id,
        date_str=date_str,
        start_ts=start_ts,
        end_ts=end_ts,
        raw_title=clean_title,
        raw_category=raw_category,
        public_category=public_category,
    )


async def sync_usc_schedule(
    base_url: str,
    days: int = 7,
    chrome_executable: str = "/usr/bin/google-chrome",
    start_date: datetime.date | None = None,
) -> list[PrivateCourseSlot]:
    """Fetch upcoming course slots across `days` Berlin calendar dates using headless system Chrome."""
    if days < 1:
        return []

    origin_date = (
        datetime.datetime.now(BERLIN_TZ).date() if start_date is None else start_date
    )
    collected: list[PrivateCourseSlot] = []

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(
            executable_path=chrome_executable,
            headless=True,
            args=["--disable-dev-shm-usage", "--no-first-run"],
        )
        try:
            context = await browser.new_context(
                locale="de-DE",
                timezone_id="Europe/Berlin",
            )
            page = await context.new_page()
            cookie_dismissed = False

            for day_offset in range(days):
                target_date = origin_date + datetime.timedelta(days=day_offset)
                date_str = target_date.strftime("%Y-%m-%d")
                url = build_dated_schedule_url(base_url, date_str)

                await page.goto(url, wait_until="domcontentloaded", timeout=20000)

                if not cookie_dismissed:
                    try:
                        btn = page.locator("#onetrust-accept-btn-handler")
                        if await btn.count() > 0 and await btn.is_visible():
                            await btn.click(timeout=2000)
                            cookie_dismissed = True
                    except Exception:
                        pass

                try:
                    await page.wait_for_selector('[role="tabpanel"]', timeout=12000)
                except Exception:
                    pass

                try:
                    await page.wait_for_selector('[role="tabpanel"] h3', timeout=4000)
                except Exception:
                    pass

                raw_cards: list[dict[str, str]] = await page.evaluate(
                    """() => {
                        const panel = document.querySelector('[role="tabpanel"]') || document.body;
                        const headings = Array.from(panel.querySelectorAll('h3'));
                        const timeRe = /\\b\\d{1,2}:\\d{2}\\s*[-–]\\s*\\d{1,2}:\\d{2}\\b/;
                        const out = [];
                        for (const h of headings) {
                            let el = h.parentElement;
                            let matched = null;
                            while (el && el !== panel) {
                                const hCount = el.querySelectorAll('h3').length;
                                if (hCount > 1) {
                                    break;
                                }
                                const txt = el.innerText || '';
                                if (timeRe.test(txt)) {
                                    matched = txt;
                                    break;
                                }
                                el = el.parentElement;
                            }
                            if (matched) {
                                out.push({
                                    title: (h.innerText || '').trim(),
                                    text: matched.trim(),
                                });
                            }
                        }
                        return out;
                    }"""
                )

                seen_spans: dict[tuple[int, int], int] = {}
                seen_exact: set[tuple[str, str]] = set()
                for card in raw_cards:
                    title = card.get("title", "")
                    text = card.get("text", "")
                    sig = (title, text)
                    if sig in seen_exact:
                        continue
                    seen_exact.add(sig)

                    provisional = parse_card_entry(date_str, title, text, ordinal_on_collision=0)
                    if provisional is None:
                        continue
                    span = (provisional.start_ts, provisional.end_ts)
                    ordinal = seen_spans.get(span, 0)
                    seen_spans[span] = ordinal + 1
                    slot = (
                        provisional
                        if ordinal == 0
                        else parse_card_entry(date_str, title, text, ordinal_on_collision=ordinal)
                    )
                    if slot is not None:
                        collected.append(slot)
        finally:
            await browser.close()

    collected.sort(key=lambda s: (s.start_ts, s.end_ts, s.slot_id))
    return collected
