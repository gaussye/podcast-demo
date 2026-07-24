import { createHash } from 'node:crypto';
import * as speechsdk from 'microsoft-cognitiveservices-speech-sdk';
import { AppError } from './errors';
import {
  PodcastScript,
  ReadinessCheckResult,
  SpeechSynthesisInput,
  SpeechSynthesizer,
  VOICE_OPTIONS,
} from './types';

const globalWithMpegMode = globalThis as typeof globalThis & { MPEGMode?: unknown };
if (!globalWithMpegMode.MPEGMode) {
  // `lamejs` references a global MPEGMode symbol internally.
  globalWithMpegMode.MPEGMode = require('lamejs/src/js/MPEGMode.js');
}
const globalWithLame = globalThis as typeof globalThis & { Lame?: unknown };
if (!globalWithLame.Lame) {
  globalWithLame.Lame = require('lamejs/src/js/Lame.js');
}
const globalWithBitStream = globalThis as typeof globalThis & { BitStream?: unknown };
if (!globalWithBitStream.BitStream) {
  globalWithBitStream.BitStream = require('lamejs/src/js/BitStream.js');
}
const lamejs = require('lamejs') as typeof import('lamejs');

const MAX_TURN_CHARS = 3000;
const MP3_SAMPLE_RATE = 24000;
const MP3_BITRATE = 48;

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function splitTurnText(text: string, maxChars = MAX_TURN_CHARS): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) {
    return [normalized];
  }

  const chunks: string[] = [];
  let remaining = normalized;

  while (remaining.length > maxChars) {
    const slice = remaining.slice(0, maxChars);
    const splitIndex = Math.max(
      slice.lastIndexOf('。'),
      slice.lastIndexOf('！'),
      slice.lastIndexOf('？'),
      slice.lastIndexOf('；'),
      slice.lastIndexOf('，'),
      slice.lastIndexOf(','),
      slice.lastIndexOf(' '),
    );
    const safeIndex = splitIndex > 0 ? splitIndex + 1 : maxChars;
    chunks.push(remaining.slice(0, safeIndex).trim());
    remaining = remaining.slice(safeIndex).trim();
  }

  if (remaining) {
    chunks.push(remaining);
  }

  return chunks;
}

// Resolves the SSML `xml:lang` for a voice: looked up from our curated `VOICE_OPTIONS` list
// first (fast, always correct for every voice we expose in the UI), falling back to parsing
// Azure's `<locale>-<ShortName>Neural` naming convention for any voice name that isn't in that
// list (e.g. a custom override passed directly to the API). Getting this wrong doesn't
// necessarily fail synthesis, but can cause mispronunciation — e.g. tagging a `yue-CN` or
// `en-US` voice as `zh-CN` — so every locale (Mandarin/Cantonese/English) must resolve correctly.
export function resolveVoiceLocale(voiceName: string): string {
  const known = VOICE_OPTIONS.find((option) => option.name === voiceName);
  if (known) {
    return known.locale;
  }

  const derived = voiceName.match(/^([a-zA-Z]{2,3}-[A-Za-z]{2,4})-/);
  return derived ? derived[1] : 'zh-CN';
}

export function buildSsml(voiceName: string, text: string): string {
  const lang = resolveVoiceLocale(voiceName);
  return [
    `<speak version='1.0' xml:lang='${escapeXml(lang)}'>`,
    `<voice name="${escapeXml(voiceName)}">`,
    escapeXml(text),
    '</voice>',
    '</speak>',
  ].join('');
}

export function expandScriptIntoSpeechChunks(input: SpeechSynthesisInput): Array<{
  speaker: 'host' | 'guest';
  voiceName: string;
  text: string;
  ssml: string;
}> {
  return input.script.turns.flatMap((turn) => {
    const voiceName = turn.speaker === 'host' ? input.hostVoice : input.guestVoice;
    return splitTurnText(turn.text).map((chunkText) => ({
      speaker: turn.speaker,
      voiceName,
      text: chunkText,
      ssml: buildSsml(voiceName, chunkText),
    }));
  });
}

export function concatenateMp3Chunks(chunks: Buffer[]): Buffer {
  // Azure Speech `audio-24khz-48kbitrate-mono-mp3` and our mock encoder both emit raw MP3
  // frame streams without per-chunk ID3 headers, so direct byte concatenation is sufficient.
  return Buffer.concat(chunks);
}

function synthesizeWithAzureChunk(
  speechKey: string,
  speechRegion: string,
  ssml: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const speechConfig = speechsdk.SpeechConfig.fromSubscription(speechKey, speechRegion);
    speechConfig.speechSynthesisOutputFormat =
      speechsdk.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3;

    const synthesizer = new speechsdk.SpeechSynthesizer(speechConfig);
    synthesizer.speakSsmlAsync(
      ssml,
      (result) => {
        synthesizer.close();
        if (result.reason !== speechsdk.ResultReason.SynthesizingAudioCompleted) {
          reject(new AppError(502, 'SPEECH_SYNTHESIS_FAILED', 'Azure Speech 未返回成功结果。'));
          return;
        }

        resolve(Buffer.from(result.audioData));
      },
      (error) => {
        synthesizer.close();
        reject(new AppError(502, 'SPEECH_SYNTHESIS_FAILED', `Azure Speech 调用失败：${error}`));
      },
    );
  });
}

function generateDeterministicMp3(text: string, voiceName: string): Buffer {
  const digest = createHash('sha256').update(`${voiceName}:${text}`).digest();
  const frequency = 220 + digest[0];
  const durationMs = Math.max(250, Math.min(900, 160 + text.length * 18));
  const totalSamples = Math.max(1152, Math.floor((MP3_SAMPLE_RATE * durationMs) / 1000));
  const encoder = new lamejs.Mp3Encoder(1, MP3_SAMPLE_RATE, MP3_BITRATE);
  const pcm = new Int16Array(totalSamples);

  for (let index = 0; index < totalSamples; index += 1) {
    const envelope = Math.sin((Math.PI * index) / totalSamples);
    pcm[index] = Math.floor(
      Math.sin((2 * Math.PI * frequency * index) / MP3_SAMPLE_RATE) * envelope * 800,
    );
  }

  const buffers: Uint8Array[] = [];
  const blockSize = 1152;
  for (let offset = 0; offset < pcm.length; offset += blockSize) {
    const block = pcm.subarray(offset, offset + blockSize);
    const encoded = encoder.encodeBuffer(block);
    if (encoded.length) {
      buffers.push(encoded);
    }
  }

  const flushed = encoder.flush();
  if (flushed.length) {
    buffers.push(flushed);
  }

  return Buffer.concat(buffers.map((item) => Buffer.from(item)));
}

export class RealAzureSpeechSynthesizer implements SpeechSynthesizer {
  readonly mode = 'real' as const;

  constructor(
    private readonly speechKey: string,
    private readonly speechRegion: string,
  ) {}

  async synthesizeScript(input: SpeechSynthesisInput): Promise<Buffer> {
    const chunks = expandScriptIntoSpeechChunks(input);
    const audioBuffers: Buffer[] = [];
    for (const chunk of chunks) {
      audioBuffers.push(
        await synthesizeWithAzureChunk(this.speechKey, this.speechRegion, chunk.ssml),
      );
    }

    return concatenateMp3Chunks(audioBuffers);
  }

  async checkReadiness(): Promise<ReadinessCheckResult> {
    return { ok: true, mode: this.mode, details: '已配置 Azure Speech。' };
  }
}

export class MockSpeechSynthesizer implements SpeechSynthesizer {
  readonly mode = 'mock' as const;

  async synthesizeScript(input: SpeechSynthesisInput): Promise<Buffer> {
    const chunks = expandScriptIntoSpeechChunks(input).map((chunk) =>
      generateDeterministicMp3(chunk.text, chunk.voiceName),
    );

    return concatenateMp3Chunks(chunks);
  }

  async checkReadiness(): Promise<ReadinessCheckResult> {
    return { ok: true, mode: this.mode, details: '使用本地 mock 语音合成。' };
  }
}
