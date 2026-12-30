from mk_noise.call_guard import CallGuard, has_active_non_yeti_input
from mk_noise.state import (
    OperatorMode,
    RuntimeState,
    evaluate_capture_state,
    to_public_runtime_state,
)


def test_state_machine_priority_order() -> None:
    # 1. MANUAL_OFF overrides missing device, active call, and schedule window.
    assert (
        evaluate_capture_state(
            mode=OperatorMode.MANUAL_OFF,
            in_schedule_window=True,
            call_active=True,
            device_ready=False,
        )
        == RuntimeState.STOPPED_MANUAL
    )

    # 2. Missing device overrides call_active and MANUAL_ON.
    assert (
        evaluate_capture_state(
            mode=OperatorMode.MANUAL_ON,
            in_schedule_window=True,
            call_active=True,
            device_ready=False,
        )
        == RuntimeState.RECOVERING_USB
    )

    # 3. Active call overrides MANUAL_ON and in_schedule_window.
    assert (
        evaluate_capture_state(
            mode=OperatorMode.MANUAL_ON,
            in_schedule_window=True,
            call_active=True,
            device_ready=True,
        )
        == RuntimeState.PAUSED_CALL
    )

    # 4. MANUAL_ON captures even outside schedule window.
    assert (
        evaluate_capture_state(
            mode=OperatorMode.MANUAL_ON,
            in_schedule_window=False,
            call_active=False,
            device_ready=True,
        )
        == RuntimeState.CAPTURING
    )

    # 4b. AUTO inside schedule window captures.
    assert (
        evaluate_capture_state(
            mode=OperatorMode.AUTO,
            in_schedule_window=True,
            call_active=False,
            device_ready=True,
        )
        == RuntimeState.CAPTURING
    )

    # 5. AUTO outside schedule window stays IDLE_SCHEDULE.
    assert (
        evaluate_capture_state(
            mode=OperatorMode.AUTO,
            in_schedule_window=False,
            call_active=False,
            device_ready=True,
        )
        == RuntimeState.IDLE_SCHEDULE
    )


def test_public_runtime_state_hides_private_calls() -> None:
    assert to_public_runtime_state(RuntimeState.PAUSED_CALL) == "PAUSED_LOCAL"
    assert to_public_runtime_state(RuntimeState.STOPPED_MANUAL) == "PAUSED_LOCAL"
    assert to_public_runtime_state(RuntimeState.CAPTURING) == "CAPTURING"
    assert to_public_runtime_state(RuntimeState.IDLE_SCHEDULE) == "IDLE_SCHEDULE"
    assert to_public_runtime_state(RuntimeState.RECOVERING_USB) == "RECOVERING_USB"


def test_pipewire_call_detection_and_15s_cooldown() -> None:
    idle_nodes = [
        {
            "info": {
                "state": "suspended",
                "props": {
                    "media.class": "Audio/Source",
                    "node.description": "Jabra Link 380 Mono",
                },
            }
        },
        {
            "info": {
                "state": "running",
                "props": {
                    "media.class": "Audio/Source",
                    "alsa.card_name": "Yeti X",
                    "node.description": "Yeti X Analog Stereo",
                },
            }
        },
        {
            "info": {
                "state": "running",
                "props": {
                    "media.class": "Stream/Input/Audio",
                    "node.name": "Peak detect",
                    "stream.monitor": "true",
                },
            }
        },
    ]
    assert has_active_non_yeti_input(idle_nodes) is False

    jabra_running = [
        {
            "info": {
                "state": "running",
                "props": {
                    "media.class": "Audio/Source",
                    "alsa.card_name": "Jabra Link 380",
                    "node.description": "Jabra Link 380 Mono",
                },
            }
        }
    ]
    assert has_active_non_yeti_input(jabra_running) is True

    now = 100.0
    guard = CallGuard(cooldown_sec=15.0, clock=lambda: now)
    assert guard.evaluate(False, now=100.0) is False
    assert guard.evaluate(True, now=110.0) is True
    assert guard.evaluate(False, now=124.9) is True
    assert guard.evaluate(False, now=125.1) is False
