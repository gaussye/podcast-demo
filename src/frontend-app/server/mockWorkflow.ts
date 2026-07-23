import { createHash } from 'node:crypto';
import { podcastScriptSchema } from './schemas';
import { PodcastScript, ReadinessCheckResult, ScriptGenerationInput, ScriptGenerator } from './types';

function splitIntoSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?；;])/u)
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function deterministicTake<T>(values: T[], desiredCount: number): T[] {
  if (values.length >= desiredCount) {
    return values.slice(0, desiredCount);
  }

  const result: T[] = [];
  for (let index = 0; index < desiredCount; index += 1) {
    result.push(values[index % values.length]);
  }
  return result;
}

function buildTurns(input: ScriptGenerationInput): PodcastScript['turns'] {
  const rawSentences = splitIntoSentences(input.documentText);
  const fallback = input.documentText.slice(0, 180).match(/.{1,28}/g) ?? ['内容摘要'];
  const sourceSentences = rawSentences.length ? rawSentences : fallback;
  const turnCount = input.targetDurationMinutes <= 5 ? 6 : input.targetDurationMinutes <= 10 ? 8 : 10;
  const chosen = deterministicTake(sourceSentences, turnCount);

  return chosen.map((sentence, index) => {
    const speaker = index % 2 === 0 ? 'host' : 'guest';
    const prefix =
      index === 0
        ? `欢迎收听本期节目。今天我们结合文档内容，聊聊“${input.style}”这个角度。`
        : index === turnCount - 1
          ? '最后我们各自给听众一个可落地的总结。'
          : speaker === 'host'
            ? '我先抛出一个观察：'
            : '我补充一个更具体的视角：';

    return {
      speaker,
      text: `${prefix}${sentence}`,
    };
  });
}

export class MockScriptGenerator implements ScriptGenerator {
  readonly mode = 'mock' as const;

  async generateScript(input: ScriptGenerationInput): Promise<PodcastScript> {
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 6);
    const topic = input.documentText.replace(/\s+/g, ' ').trim().slice(0, 24) || '播客主题';
    const script = podcastScriptSchema.parse({
      title: `双人播客脚本：${topic} · ${digest}`,
      hostVoiceHint: 'zh-CN-XiaoxiaoNeural',
      guestVoiceHint: 'zh-CN-YunxiNeural',
      turns: buildTurns(input),
    });

    return script;
  }

  async checkReadiness(): Promise<ReadinessCheckResult> {
    return { ok: true, mode: this.mode, details: '使用本地 mock workflow。' };
  }
}
