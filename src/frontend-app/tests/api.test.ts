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

const fixturesDir = path.join(process.cwd(), 'tests', 'fixtures');

function createTestApp() {
  const testDataDir = path.join(process.cwd(), '.data', `vitest-${Date.now()}-${Math.random()}`);
  return {
    app: createApp({
      config: { ...loadConfig(), dataDir: testDataDir },
      logger: createLogger(),
      jobStore: new InMemoryJobStore(),
      scriptGenerator: new MockScriptGenerator(),
      speechSynthesizer: new MockSpeechSynthesizer(),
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
});
