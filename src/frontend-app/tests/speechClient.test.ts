import {
  MockSpeechSynthesizer,
  concatenateMp3Chunks,
  escapeXml,
  expandScriptIntoSpeechChunks,
  splitTurnText,
} from '../server/speechClient';

describe('speech helpers', () => {
  it('escapes ssml-sensitive characters', () => {
    expect(escapeXml(`<tag attr="x">Tom & Jerry's</tag>`)).toBe(
      '&lt;tag attr=&quot;x&quot;&gt;Tom &amp; Jerry&apos;s&lt;/tag&gt;',
    );
  });

  it('splits overlong turns into safe chunks', () => {
    const chunks = splitTurnText(`第一段。${'很长的内容，'.repeat(600)}`, 3000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 3000)).toBe(true);
  });

  it('expands speaker turns to voiced ssml chunks', () => {
    const chunks = expandScriptIntoSpeechChunks({
      script: {
        title: 'demo',
        turns: [
          { speaker: 'host', text: '主持人<测试>' },
          { speaker: 'guest', text: '嘉宾&补充' },
        ],
      },
      hostVoice: 'host-voice',
      guestVoice: 'guest-voice',
    });
    expect(chunks[0].ssml).toContain('&lt;测试&gt;');
    expect(chunks[1].voiceName).toBe('guest-voice');
  });

  it('concatenates mp3 byte chunks losslessly', () => {
    const output = concatenateMp3Chunks([Buffer.from([1, 2]), Buffer.from([3, 4, 5])]);
    expect(output.equals(Buffer.from([1, 2, 3, 4, 5]))).toBe(true);
  });

  it('creates deterministic mock audio buffers', async () => {
    const synthesizer = new MockSpeechSynthesizer();
    const input = {
      script: {
        title: 'demo',
        turns: [
          { speaker: 'host' as const, text: '你好，这是一段测试。' },
          { speaker: 'guest' as const, text: '我来补充一下。' },
        ],
      },
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
    };

    const first = await synthesizer.synthesizeScript(input);
    const second = await synthesizer.synthesizeScript(input);
    expect(first.length).toBeGreaterThan(0);
    expect(first.equals(second)).toBe(true);
  });
});
