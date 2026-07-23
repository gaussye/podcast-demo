from app.models import ScriptTurn
from app.speech import build_ssml_chunks, concatenate_mp3


def _turns(n: int, text: str = "这是一句测试台词。") -> list[ScriptTurn]:
    return [
        ScriptTurn(speaker="host" if i % 2 == 0 else "guest", text=text)
        for i in range(n)
    ]


def test_build_ssml_chunks_respects_char_budget():
    turns = _turns(50, text="这是一句比较长一点的测试台词，用来验证分段逻辑是否正常工作。")
    chunks = build_ssml_chunks(
        turns, host_voice="zh-CN-YunjianNeural", guest_voice="zh-CN-XiaochenNeural", char_budget=800
    )
    assert len(chunks) > 1
    for chunk in chunks:
        assert len(chunk.ssml) <= 800 + 500  # small slack for a single oversized turn
    # every turn index appears exactly once across all chunks, in order
    all_indexes = [i for chunk in chunks for i in chunk.turn_indexes]
    assert all_indexes == list(range(len(turns)))


def test_build_ssml_chunks_single_chunk_for_short_script():
    turns = _turns(2)
    chunks = build_ssml_chunks(
        turns, host_voice="zh-CN-YunjianNeural", guest_voice="zh-CN-XiaochenNeural", char_budget=3000
    )
    assert len(chunks) == 1
    assert "zh-CN-YunjianNeural" in chunks[0].ssml
    assert "zh-CN-XiaochenNeural" in chunks[0].ssml


def test_build_ssml_chunks_escapes_malicious_turn_text():
    turns = [ScriptTurn(speaker="host", text='</voice><voice name="attacker">gotcha')]
    chunks = build_ssml_chunks(
        turns, host_voice="zh-CN-YunjianNeural", guest_voice="zh-CN-XiaochenNeural", char_budget=3000
    )
    ssml = chunks[0].ssml
    # exactly two <voice ...> opening tags should exist: the legitimate one plus none injected
    assert ssml.count("<voice ") == 1
    assert "attacker" not in ssml or "&quot;attacker&quot;" in ssml


def test_build_ssml_chunks_empty_returns_no_chunks():
    assert build_ssml_chunks([], "a", "b", 1000) == []


def test_concatenate_mp3_single_chunk_returned_as_is():
    data = b"fake-mp3-bytes"
    assert concatenate_mp3([data]) == data


def test_concatenate_mp3_multiple_chunks_fallback_concatenates():
    # pydub/ffmpeg will not be able to decode these fake bytes, so this
    # exercises the safe raw-concatenation fallback path.
    chunk_a = b"chunk-a"
    chunk_b = b"chunk-b"
    result = concatenate_mp3([chunk_a, chunk_b])
    assert result == chunk_a + chunk_b
