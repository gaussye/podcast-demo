import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { loadConfig } from '../server/config';
import { InMemoryJobStore } from '../server/jobStore';
import { createLogger } from '../server/logger';
import { MockScriptGenerator } from '../server/mockWorkflow';
import { MockSpeechSynthesizer } from '../server/speechClient';
import { LocalDiskBlobStore } from '../server/storageClient';
import {
  PodcastScript,
  ReadinessCheckResult,
  ScriptGenerationInput,
  ScriptGenerator,
  SpeechSynthesisInput,
  SpeechSynthesizer,
} from '../server/types';

const fixturesDir = path.join(process.cwd(), 'tests', 'fixtures');

// Fails on its first call (simulating a transient error such as a model 429), then delegates to
// the mock generator on every subsequent call -- used to prove a failed script-generation attempt
// doesn't permanently poison the underlying document.
class FailOnceScriptGenerator implements ScriptGenerator {
  readonly mode = 'mock' as const;
  private readonly delegate = new MockScriptGenerator();
  private calls = 0;

  async generateScript(input: ScriptGenerationInput): Promise<PodcastScript> {
    this.calls += 1;
    if (this.calls === 1) {
      throw new Error('simulated transient script generation failure (e.g. model rate limit)');
    }
    return this.delegate.generateScript(input);
  }

  async checkReadiness(): Promise<ReadinessCheckResult> {
    return { ok: true, mode: this.mode };
  }
}

// Same idea, but for audio synthesis -- simulates a transient Azure Speech error on the first
// synthesis attempt only.
class FailOnceSpeechSynthesizer implements SpeechSynthesizer {
  readonly mode = 'mock' as const;
  private readonly delegate = new MockSpeechSynthesizer();
  private calls = 0;

  async synthesizeScript(input: SpeechSynthesisInput): Promise<Buffer> {
    this.calls += 1;
    if (this.calls === 1) {
      throw new Error('simulated transient speech synthesis failure');
    }
    return this.delegate.synthesizeScript(input);
  }

  async checkReadiness(): Promise<ReadinessCheckResult> {
    return { ok: true, mode: this.mode };
  }
}

function createTestApp(overrides: { scriptGenerator?: ScriptGenerator; speechSynthesizer?: SpeechSynthesizer } = {}) {
  const testDataDir = path.join(process.cwd(), '.data', `vitest-${Date.now()}-${Math.random()}`);
  return {
    app: createApp({
      config: { ...loadConfig(), dataDir: testDataDir },
      logger: createLogger(),
      jobStore: new InMemoryJobStore(),
      scriptGenerator: overrides.scriptGenerator ?? new MockScriptGenerator(),
      speechSynthesizer: overrides.speechSynthesizer ?? new MockSpeechSynthesizer(),
      blobStore: new LocalDiskBlobStore(path.join(testDataDir, 'blobs')),
    }),
    testDataDir,
  };
}

async function uploadFixture(app: ReturnType<typeof request>, fixtureName = 'sample.pdf', requestId = 'doc-1') {
  return app
    .post('/api/documents')
    .field('requestId', requestId)
    .attach('file', path.join(fixturesDir, fixtureName));
}

describe('api integration', () => {
  it('returns 200 for healthz and readyz in mock mode', async () => {
    const { app } = createTestApp();
    await request(app).get('/healthz').expect(200);
    await request(app).get('/readyz').expect(200);
  });

  it('rejects unsupported uploads with a structured 4xx body', async () => {
    const { app } = createTestApp();
    const response = await request(app)
      .post('/api/documents')
      .field('requestId', 'bad-upload')
      .attach('file', path.join(fixturesDir, 'sample.txt'))
      .expect(400);

    expect(response.body.error.code).toBe('UPLOAD_EXTENSION_INVALID');
  });

  it('rejects oversized uploads', async () => {
    const { app } = createTestApp();
    const response = await request(app)
      .post('/api/documents')
      .field('requestId', 'big-upload')
      .attach('file', Buffer.alloc(20 * 1024 * 1024 + 1, 1), 'large.pdf')
      .expect(413);

    expect(response.body.error.code).toBe('UPLOAD_TOO_LARGE');
  });

  it('returns 403 when audio is requested before script confirmation', async () => {
    const { app } = createTestApp();
    const client = request(app);
    const uploadResponse = await uploadFixture(client, 'sample.pptx', 'doc-audio-1');
    const scriptResponse = await client.post('/api/scripts').send({
      documentId: uploadResponse.body.document.id,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '轻松讲解',
      requestId: 'script-audio-1',
    });

    const response = await client.post('/api/audio-jobs').send({
      documentId: uploadResponse.body.document.id,
      scriptId: scriptResponse.body.script.id,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'audio-audio-1',
    });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('SCRIPT_NOT_CONFIRMED');
  });

  it('reuses the same audio job for the same idempotency key', async () => {
    const { app } = createTestApp();
    const client = request(app);
    const uploadResponse = await uploadFixture(client, 'sample.pptx', 'doc-audio-2');
    const scriptResponse = await client.post('/api/scripts').send({
      documentId: uploadResponse.body.document.id,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '轻松讲解',
      requestId: 'script-audio-2',
    });
    await client
      .post(`/api/scripts/${scriptResponse.body.script.id}/confirm`)
      .send({ requestId: 'confirm-audio-2' })
      .expect(200);

    const first = await client.post('/api/audio-jobs').send({
      documentId: uploadResponse.body.document.id,
      scriptId: scriptResponse.body.script.id,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'audio-audio-2',
    });
    const second = await client.post('/api/audio-jobs').send({
      documentId: uploadResponse.body.document.id,
      scriptId: scriptResponse.body.script.id,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'audio-audio-2',
    });

    expect(first.body.audioJob.id).toBe(second.body.audioJob.id);
  });

  it('supports end-to-end mock upload and download flow', async () => {
    const { app, testDataDir } = createTestApp();
    const client = request(app);
    const uploadResponse = await uploadFixture(client, 'sample.pptx', 'doc-flow-1');
    const scriptResponse = await client.post('/api/scripts').send({
      documentId: uploadResponse.body.document.id,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '信息清晰',
      requestId: 'script-flow-1',
    });
    await client
      .post(`/api/scripts/${scriptResponse.body.script.id}/confirm`)
      .send({ requestId: 'confirm-flow-1' })
      .expect(200);

    const audioResponse = await client.post('/api/audio-jobs').send({
      documentId: uploadResponse.body.document.id,
      scriptId: scriptResponse.body.script.id,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'audio-flow-1',
    });

    let finalJob = audioResponse.body.audioJob;
    for (let attempt = 0; attempt < 20 && finalJob.status === 'audio_pending'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      finalJob = (await client.get(`/api/audio-jobs/${finalJob.id}`)).body.audioJob;
    }

    expect(finalJob.status).toBe('audio_ready');
    const download = await client.get(`/api/audio-jobs/${finalJob.id}/download`).expect(200);
    expect(download.headers['content-type']).toContain('audio/mpeg');
    expect(download.body.length).toBeGreaterThan(0);

    await fs.rm(testDataDir, { recursive: true, force: true });
  });

  it('does not permanently poison a document after a transient script-generation failure', async () => {
    const { app } = createTestApp({ scriptGenerator: new FailOnceScriptGenerator() });
    const client = request(app);
    const uploadResponse = await uploadFixture(client, 'sample.pptx', 'doc-retry-script-1');
    const documentId = uploadResponse.body.document.id;

    const failedAttempt = await client.post('/api/scripts').send({
      documentId,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '轻松讲解',
      requestId: 'script-retry-1-attempt-1',
    });
    expect(failedAttempt.status).toBe(500);

    // The document itself must remain retryable -- not flipped to a permanent 'failed' state --
    // so a second attempt (a fresh requestId, exactly what the browser client generates on
    // every click) succeeds against the same document.
    const retryAttempt = await client.post('/api/scripts').send({
      documentId,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '轻松讲解',
      requestId: 'script-retry-1-attempt-2',
    });
    expect(retryAttempt.status).toBe(201);
    expect(retryAttempt.body.script.status).toBe('ready');
  });

  it('does not permanently poison a document after a transient audio-synthesis failure', async () => {
    const { app } = createTestApp({ speechSynthesizer: new FailOnceSpeechSynthesizer() });
    const client = request(app);
    const uploadResponse = await uploadFixture(client, 'sample.pptx', 'doc-retry-audio-1');
    const scriptResponse = await client.post('/api/scripts').send({
      documentId: uploadResponse.body.document.id,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '轻松讲解',
      requestId: 'script-retry-audio-1',
    });
    await client
      .post(`/api/scripts/${scriptResponse.body.script.id}/confirm`)
      .send({ requestId: 'confirm-retry-audio-1' })
      .expect(200);

    const firstJob = await client.post('/api/audio-jobs').send({
      documentId: uploadResponse.body.document.id,
      scriptId: scriptResponse.body.script.id,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'audio-retry-audio-1-attempt-1',
    });

    let failedJob = firstJob.body.audioJob;
    for (let attempt = 0; attempt < 20 && failedJob.status === 'audio_pending'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      failedJob = (await client.get(`/api/audio-jobs/${failedJob.id}`)).body.audioJob;
    }
    expect(failedJob.status).toBe('failed');

    // Document must have reverted to 'script_confirmed' (not 'failed'), so a retry with a fresh
    // requestId is accepted rather than rejected with SCRIPT_NOT_CONFIRMED.
    const retryJob = await client.post('/api/audio-jobs').send({
      documentId: uploadResponse.body.document.id,
      scriptId: scriptResponse.body.script.id,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'audio-retry-audio-1-attempt-2',
    });
    expect(retryJob.status).toBe(202);
  });

  it('allows generating audio again after a prior generation already succeeded, and lists full history', async () => {
    const { app } = createTestApp();
    const client = request(app);
    const uploadResponse = await uploadFixture(client, 'sample.pptx', 'doc-regen-audio-1');
    const scriptResponse = await client.post('/api/scripts').send({
      documentId: uploadResponse.body.document.id,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '轻松讲解',
      requestId: 'script-regen-audio-1',
    });
    await client
      .post(`/api/scripts/${scriptResponse.body.script.id}/confirm`)
      .send({ requestId: 'confirm-regen-audio-1' })
      .expect(200);

    const documentId = uploadResponse.body.document.id;
    const scriptId = scriptResponse.body.script.id;

    const firstJob = await client.post('/api/audio-jobs').send({
      documentId,
      scriptId,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'audio-regen-1',
    });
    expect(firstJob.status).toBe(202);

    let job1 = firstJob.body.audioJob;
    for (let attempt = 0; attempt < 20 && job1.status === 'audio_pending'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      job1 = (await client.get(`/api/audio-jobs/${job1.id}`)).body.audioJob;
    }
    expect(job1.status).toBe('audio_ready');

    // Regression test: previously, once document.status moved past 'script_confirmed' (to
    // 'audio_ready' after the first successful job), a second generation attempt was rejected
    // with SCRIPT_NOT_CONFIRMED even though the script itself was still confirmed. This must now
    // succeed -- users should be able to regenerate audio (e.g. with a different voice) freely
    // once the script has been confirmed once.
    const secondJob = await client.post('/api/audio-jobs').send({
      documentId,
      scriptId,
      hostVoice: 'zh-CN-YunyangNeural',
      guestVoice: 'zh-CN-XiaoyiNeural',
      requestId: 'audio-regen-2',
    });
    expect(secondJob.status).toBe(202);

    let job2 = secondJob.body.audioJob;
    for (let attempt = 0; attempt < 20 && job2.status === 'audio_pending'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      job2 = (await client.get(`/api/audio-jobs/${job2.id}`)).body.audioJob;
    }
    expect(job2.status).toBe('audio_ready');

    // The full history endpoint must return both jobs, newest first.
    const history = await client.get(`/api/documents/${documentId}/audio-jobs`).expect(200);
    expect(history.body.audioJobs).toHaveLength(2);
    expect(history.body.audioJobs[0].id).toBe(job2.id);
    expect(history.body.audioJobs[1].id).toBe(job1.id);
  });
});
