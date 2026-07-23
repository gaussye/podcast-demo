"""Pydantic request/response models with strict structural validation.

These schemas are the enforcement point for "structured model output
validation" — any script text submitted to /synthesize (whether produced by
Copilot Studio's generative AI node, or edited by the end user) must conform
to this schema or the request is rejected with a clear error before any
Speech API calls are made.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator

from .config import get_settings

Speaker = Literal["host", "guest"]
TargetMinutes = Literal[5, 10, 15]


class PageText(BaseModel):
    page_number: int = Field(ge=1)
    text: str


class ExtractResponse(BaseModel):
    filename: str
    pages: list[PageText]
    total_chars: int


class ScriptTurn(BaseModel):
    speaker: Speaker
    text: str = Field(min_length=1)

    @field_validator("text")
    @classmethod
    def _bounded_text(cls, v: str) -> str:
        settings = get_settings()
        v = v.strip()
        if not v:
            raise ValueError("turn text must not be blank")
        if len(v) > settings.max_turn_chars:
            raise ValueError(
                f"turn text exceeds max_turn_chars ({settings.max_turn_chars})"
            )
        return v


class SynthesizeRequest(BaseModel):
    idempotency_key: str = Field(min_length=1, max_length=200)
    turns: list[ScriptTurn]
    host_voice: str
    guest_voice: str
    target_minutes: TargetMinutes = 10

    @field_validator("turns")
    @classmethod
    def _validate_turns(cls, v: list[ScriptTurn]) -> list[ScriptTurn]:
        settings = get_settings()
        if not v:
            raise ValueError("turns must not be empty")
        if len(v) > settings.max_turns:
            raise ValueError(f"too many turns (max {settings.max_turns})")
        total_chars = sum(len(t.text) for t in v)
        if total_chars > settings.max_total_script_chars:
            raise ValueError("script exceeds maximum total character budget")
        return v

    @field_validator("host_voice", "guest_voice")
    @classmethod
    def _validate_voice(cls, v: str) -> str:
        settings = get_settings()
        if v not in settings.allowed_voices:
            raise ValueError(
                f"voice '{v}' is not an allowed zh-CN neural voice"
            )
        return v


JobState = Literal["queued", "processing", "succeeded", "failed"]


class JobStatus(BaseModel):
    job_id: str
    status: JobState
    progress_percent: int = 0
    audio_url: str | None = None
    error: str | None = None
