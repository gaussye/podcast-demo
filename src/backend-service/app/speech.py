"""SSML-safe chunking, Azure AI Speech synthesis, and MP3 concatenation.

Long two-host scripts are split into multiple synthesis requests so that:
- each request stays comfortably under Azure AI Speech's SSML payload limits
- a single bad turn cannot force the entire episode to be re-synthesized

Each turn's text is XML-escaped before being embedded in SSML (see
``security.escape_xml_text``) so that a turn originating from an untrusted
uploaded document cannot break out of the <voice> element and inject extra
SSML markup/attributes into the request sent to Azure AI Speech.
"""
from __future__ import annotations

import io
import logging
from dataclasses import dataclass

from .models import ScriptTurn
from .security import escape_xml_text

logger = logging.getLogger("podcast_studio.speech")

_SSML_LANG = "zh-CN"


@dataclass
class SsmlChunk:
    ssml: str
    turn_indexes: list[int]


def _turn_ssml_fragment(turn: ScriptTurn, voice_name: str) -> str:
    safe_text = escape_xml_text(turn.text)
    return f'<voice name="{voice_name}">{safe_text}</voice>'


def build_ssml_chunks(
    turns: list[ScriptTurn],
    host_voice: str,
    guest_voice: str,
    char_budget: int,
) -> list[SsmlChunk]:
    """Group turns into SSML chunks that each stay under ``char_budget``.

    A single turn that alone exceeds the budget is still emitted as its own
    (oversized) chunk rather than being silently truncated or dropped —
    callers may choose to reject such scripts earlier via schema validation
    (``max_turn_chars``), but this function stays defensive regardless.
    """
    if not turns:
        return []

    envelope_overhead = len(
        f'<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" '
        f'xml:lang="{_SSML_LANG}"></speak>'
    )
    budget = max(char_budget - envelope_overhead, 200)

    chunks: list[SsmlChunk] = []
    current_fragments: list[str] = []
    current_indexes: list[int] = []
    current_len = 0

    def flush() -> None:
        nonlocal current_fragments, current_indexes, current_len
        if not current_fragments:
            return
        body = "".join(current_fragments)
        ssml = (
            f'<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" '
            f'xml:lang="{_SSML_LANG}">{body}</speak>'
        )
        chunks.append(SsmlChunk(ssml=ssml, turn_indexes=list(current_indexes)))
        current_fragments = []
        current_indexes = []
        current_len = 0

    for idx, turn in enumerate(turns):
        voice_name = host_voice if turn.speaker == "host" else guest_voice
        fragment = _turn_ssml_fragment(turn, voice_name)
        if current_fragments and current_len + len(fragment) > budget:
            flush()
        current_fragments.append(fragment)
        current_indexes.append(idx)
        current_len += len(fragment)

    flush()
    return chunks


class SpeechSynthesisError(RuntimeError):
    pass


def synthesize_ssml(ssml: str, speech_key: str, speech_region: str) -> bytes:
    """Call Azure AI Speech to synthesize one SSML chunk to MP3 bytes.

    Imports the Speech SDK lazily so that unit tests can run without the
    native SDK installed/mocked, and so a missing SDK only breaks the actual
    synthesis path, not module import.
    """
    import azure.cognitiveservices.speech as speechsdk

    speech_config = speechsdk.SpeechConfig(subscription=speech_key, region=speech_region)
    speech_config.set_speech_synthesis_output_format(
        speechsdk.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3
    )
    synthesizer = speechsdk.SpeechSynthesizer(speech_config=speech_config, audio_config=None)
    result = synthesizer.speak_ssml_async(ssml).get()

    if result.reason == speechsdk.ResultReason.SynthesizingAudioCompleted:
        return bytes(result.audio_data)

    cancellation = result.cancellation_details
    detail = getattr(cancellation, "error_details", None) if cancellation else None
    raise SpeechSynthesisError(f"Speech synthesis failed: {detail or result.reason}")


def concatenate_mp3(chunks: list[bytes]) -> bytes:
    """Concatenate synthesized MP3 chunks into a single episode file.

    Prefers ``pydub``/ffmpeg for a correctly re-encoded, gapless result. Falls
    back to raw byte concatenation (valid because Azure AI Speech emits
    consecutive constant-format MP3 frame streams with no ID3 headers for
    this output format) when ffmpeg isn't available, e.g. in lightweight test
    environments.
    """
    if not chunks:
        raise SpeechSynthesisError("No audio chunks to concatenate.")
    if len(chunks) == 1:
        return chunks[0]

    try:
        from pydub import AudioSegment

        combined = AudioSegment.empty()
        for chunk in chunks:
            combined += AudioSegment.from_file(io.BytesIO(chunk), format="mp3")
        buffer = io.BytesIO()
        combined.export(buffer, format="mp3")
        return buffer.getvalue()
    except Exception:  # noqa: BLE001 - ffmpeg/pydub unavailable, use safe fallback
        logger.info("pydub/ffmpeg unavailable, falling back to raw MP3 concatenation")
        return b"".join(chunks)
