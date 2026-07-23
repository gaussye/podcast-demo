import pytest
from pydantic import ValidationError as PydanticValidationError

from app.models import ScriptTurn, SynthesizeRequest


def _valid_turns():
    return [
        {"speaker": "host", "text": "欢迎收听本期播客。"},
        {"speaker": "guest", "text": "很高兴来到这里。"},
    ]


def test_valid_synthesize_request_parses():
    req = SynthesizeRequest(
        idempotency_key="abc123",
        turns=_valid_turns(),
        host_voice="zh-CN-YunjianNeural",
        guest_voice="zh-CN-XiaochenNeural",
        target_minutes=10,
    )
    assert len(req.turns) == 2
    assert req.target_minutes == 10


def test_rejects_invalid_speaker_literal():
    with pytest.raises(PydanticValidationError):
        ScriptTurn(speaker="narrator", text="not allowed")


def test_rejects_blank_turn_text():
    with pytest.raises(PydanticValidationError):
        ScriptTurn(speaker="host", text="   ")


def test_rejects_empty_turns_list():
    with pytest.raises(PydanticValidationError):
        SynthesizeRequest(
            idempotency_key="k",
            turns=[],
            host_voice="zh-CN-YunjianNeural",
            guest_voice="zh-CN-XiaochenNeural",
        )


def test_rejects_disallowed_target_minutes():
    with pytest.raises(PydanticValidationError):
        SynthesizeRequest(
            idempotency_key="k",
            turns=_valid_turns(),
            host_voice="zh-CN-YunjianNeural",
            guest_voice="zh-CN-XiaochenNeural",
            target_minutes=7,
        )


def test_rejects_disallowed_voice():
    with pytest.raises(PydanticValidationError):
        SynthesizeRequest(
            idempotency_key="k",
            turns=_valid_turns(),
            host_voice="en-US-JennyNeural",
            guest_voice="zh-CN-XiaochenNeural",
        )


def test_rejects_turn_text_over_limit():
    with pytest.raises(PydanticValidationError):
        ScriptTurn(speaker="host", text="x" * 3000)
