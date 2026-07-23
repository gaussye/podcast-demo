import { podcastScriptSchema } from '../server/schemas';

describe('workflow script schema', () => {
  it('accepts valid script json', () => {
    const parsed = podcastScriptSchema.parse({
      title: '测试播客',
      hostVoiceHint: 'zh-CN-XiaoxiaoNeural',
      guestVoiceHint: 'zh-CN-YunxiNeural',
      turns: [
        { speaker: 'host', text: '开场。' },
        { speaker: 'guest', text: '回应。' },
      ],
    });

    expect(parsed.turns).toHaveLength(2);
  });

  it('rejects invalid speaker values', () => {
    expect(() =>
      podcastScriptSchema.parse({
        title: 'bad',
        turns: [
          { speaker: 'narrator', text: '不应该通过。' },
          { speaker: 'guest', text: '回应。' },
        ],
      }),
    ).toThrow();
  });
});
