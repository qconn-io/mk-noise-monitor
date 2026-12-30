"""Deterministic capture state machine and public privacy projection."""

from enum import StrEnum
from typing import Literal


class OperatorMode(StrEnum):
    AUTO = "AUTO"
    MANUAL_ON = "MANUAL_ON"
    MANUAL_OFF = "MANUAL_OFF"


class RuntimeState(StrEnum):
    CAPTURING = "CAPTURING"
    IDLE_SCHEDULE = "IDLE_SCHEDULE"
    PAUSED_CALL = "PAUSED_CALL"
    STOPPED_MANUAL = "STOPPED_MANUAL"
    RECOVERING_USB = "RECOVERING_USB"


PublicRuntimeState = Literal[
    "CAPTURING",
    "IDLE_SCHEDULE",
    "PAUSED_LOCAL",
    "RECOVERING_USB",
]


def evaluate_capture_state(
    mode: OperatorMode,
    in_schedule_window: bool,
    call_active: bool,
    device_ready: bool,
) -> RuntimeState:
    if mode == OperatorMode.MANUAL_OFF:
        return RuntimeState.STOPPED_MANUAL
    if not device_ready:
        return RuntimeState.RECOVERING_USB
    if call_active:
        return RuntimeState.PAUSED_CALL
    if mode == OperatorMode.MANUAL_ON or in_schedule_window:
        return RuntimeState.CAPTURING
    return RuntimeState.IDLE_SCHEDULE


def to_public_runtime_state(state: RuntimeState) -> PublicRuntimeState:
    # Collapse PAUSED_CALL and STOPPED_MANUAL into PAUSED_LOCAL so resident phone calls never leak publicly.
    if state in (RuntimeState.PAUSED_CALL, RuntimeState.STOPPED_MANUAL):
        return "PAUSED_LOCAL"
    if state == RuntimeState.CAPTURING:
        return "CAPTURING"
    if state == RuntimeState.RECOVERING_USB:
        return "RECOVERING_USB"
    return "IDLE_SCHEDULE"
