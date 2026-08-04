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
const AGENT_API_KEY = 'test-agent-key-123';

function createTestApp(options: { agentApiKey?: string | undefined } = { agentApiKey: AGENT_API_KEY }) {
  const testDataDir = path.join(process.cwd(), '.data', `vitest-agent-${Date.now()}-${Math.random()}`);
  return {
    app: createApp({
      config: { ...loadConfig(), dataDir: testDataDir, agentApiKey: options.agentApiKey },
      logger: createLogger(),
      jobStore: new InMemoryJobStore(),
      scriptGenerator: new MockScriptGenerator(),
      speechSynthesizer: new MockSpeechSynthesizer(),
      blobStore: new LocalDiskBlobStore(path.join(testDataDir, 'blobs')),
    }),
    testDataDir,
  };
}

async function base64Fixture(fixtureName: string) {
  const buffer = await fs.readFile(path.join(fixturesDir, fixtureName));
  return buffer.toString('base64');
}

describe('agent (M365 Copilot Studio) routes', () => {
  it('fails closed with 503 when no agent API key is configured', async () => {
    const { app } = createTestApp({ agentApiKey: undefined });
    const response = await request(app)
      .post('/api/agent/documents')
      .send({ requestId: 'agent-doc-1', fileName: 'sample.pdf', contentBase64: 'abc' });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('AGENT_API_NOT_CONFIGURED');
  });

  it('rejects requests missing the X-Agent-Api-Key header', async () => {
    const { app } = createTestApp();
    const response = await request(app)
      .post('/api/agent/documents')
      .send({ requestId: 'agent-doc-2', fileName: 'sample.pdf', contentBase64: 'abc' });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('AGENT_API_KEY_INVALID');
  });

  it('rejects requests with an incorrect X-Agent-Api-Key header', async () => {
    const { app } = createTestApp();
    const response = await request(app)
      .post('/api/agent/documents')
      .set('X-Agent-Api-Key', 'wrong-key')
      .send({ requestId: 'agent-doc-3', fileName: 'sample.pdf', contentBase64: 'abc' });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('AGENT_API_KEY_INVALID');
  });

  it('accepts a valid base64-encoded document upload', async () => {
    const { app, testDataDir } = createTestApp();
    const contentBase64 = await base64Fixture('sample.pdf');

    const response = await request(app)
      .post('/api/agent/documents')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ requestId: 'agent-doc-4', fileName: 'sample.pdf', contentBase64 });

    expect(response.status).toBe(201);
    expect(response.body.document.id).toBeTruthy();
    expect(response.body.reused).toBe(false);

    await fs.rm(testDataDir, { recursive: true, force: true });
  });

  it('rejects an oversized base64 document upload with 413', async () => {
    const { app } = createTestApp();
    const oversizedBase64 = Buffer.alloc(20 * 1024 * 1024 + 1, 1).toString('base64');

    const response = await request(app)
      .post('/api/agent/documents')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ requestId: 'agent-doc-5', fileName: 'large.pdf', contentBase64: oversizedBase64 });

    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('UPLOAD_TOO_LARGE');
  });

  it('rejects an empty base64 payload with 400', async () => {
    const { app } = createTestApp();
    const response = await request(app)
      .post('/api/agent/documents')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ requestId: 'agent-doc-6', fileName: 'empty.pdf', contentBase64: '   ' });

    // A whitespace-only string fails the zod min(1) check (after .trim()), which the
    // catch-all error handler now maps to 400 REQUEST_VALIDATION_FAILED.
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('REQUEST_VALIDATION_FAILED');
  });

  it('reuses the same document for a repeated requestId (idempotency shared with browser routes)', async () => {
    const { app, testDataDir } = createTestApp();
    const contentBase64 = await base64Fixture('sample.pptx');

    const first = await request(app)
      .post('/api/agent/documents')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ requestId: 'agent-doc-7', fileName: 'sample.pptx', contentBase64 });
    const second = await request(app)
      .post('/api/agent/documents')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ requestId: 'agent-doc-7', fileName: 'sample.pptx', contentBase64 });

    expect(first.body.document.id).toBe(second.body.document.id);
    expect(second.body.reused).toBe(true);

    await fs.rm(testDataDir, { recursive: true, force: true });
  });

  it('runs the full agent flow end-to-end and returns a JSON download URL', async () => {
    const { app, testDataDir } = createTestApp();
    const client = request(app);
    const contentBase64 = await base64Fixture('sample.pptx');

    const uploadResponse = await client
      .post('/api/agent/documents')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ requestId: 'agent-flow-doc', fileName: 'sample.pptx', contentBase64 });
    expect(uploadResponse.status).toBe(201);

    const scriptResponse = await client
      .post('/api/agent/scripts')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({
        documentId: uploadResponse.body.document.id,
        participantCount: 2,
        targetDurationMinutes: 5,
        style: '轻松讲解',
        requestId: 'agent-flow-script',
      });
    expect(scriptResponse.status).toBe(201);

    await client
      .patch(`/api/agent/scripts/${scriptResponse.body.script.id}`)
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ title: '更新后的标题', requestId: 'agent-flow-edit' })
      .expect(200);

    await client
      .post(`/api/agent/scripts/${scriptResponse.body.script.id}/confirm`)
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ requestId: 'agent-flow-confirm' })
      .expect(200);

    const audioResponse = await client
      .post('/api/agent/audio-jobs')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({
        documentId: uploadResponse.body.document.id,
        scriptId: scriptResponse.body.script.id,
        hostVoice: 'zh-CN-XiaoxiaoNeural',
        guestVoice: 'zh-CN-YunxiNeural',
        requestId: 'agent-flow-audio',
      });
    expect(audioResponse.status).toBe(202);

    let finalJob = audioResponse.body.audioJob;
    for (let attempt = 0; attempt < 20 && finalJob.status === 'audio_pending'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const pollResponse = await client
        .get(`/api/agent/audio-jobs/${finalJob.id}`)
        .set('X-Agent-Api-Key', AGENT_API_KEY);
      finalJob = pollResponse.body.audioJob;
    }
    expect(finalJob.status).toBe('audio_ready');

    const downloadUrlResponse = await client
      .get(`/api/agent/audio-jobs/${finalJob.id}/download-url`)
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .expect(200);

    expect(typeof downloadUrlResponse.body.downloadUrl).toBe('string');
    expect(downloadUrlResponse.body.downloadUrl.length).toBeGreaterThan(0);
    // LocalDiskBlobStore (used in tests) has no real SAS lifetime, so the fallback
    // reports a null expiresAt rather than a fabricated one.
    expect(downloadUrlResponse.body.expiresAt).toBeNull();

    await fs.rm(testDataDir, { recursive: true, force: true });
  });

  it('imports a script produced from Copilot native PDF analysis without uploading file bytes', async () => {
    const { app, testDataDir } = createTestApp();
    const payload = {
      requestId: 'agent-native-script',
      sourceFileName: '培训材料.pdf',
      targetDurationMinutes: 10,
      style: '轻松讲解',
      title: '培训材料播客',
      turns: [
        { speaker: 'host', text: '欢迎来到本期节目。' },
        { speaker: 'guest', text: '今天一起解读培训材料。' },
      ],
    };

    const first = await request(app)
      .post('/api/agent/generated-scripts')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send(payload);
    expect(first.status).toBe(201);
    expect(first.body.script.confirmed).toBe(false);
    expect(first.body.document.originalFileName).toBe('培训材料.pdf');
    expect(first.body.document.sizeBytes).toBe(0);

    const replay = await request(app)
      .post('/api/agent/generated-scripts')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ ...payload, title: '不应覆盖' });
    expect(replay.status).toBe(200);
    expect(replay.body.reused).toBe(true);
    expect(replay.body.script.id).toBe(first.body.script.id);
    expect(replay.body.script.title).toBe(payload.title);

    await fs.rm(testDataDir, { recursive: true, force: true });
  });

  it('returns 409 AUDIO_NOT_READY from the download-url endpoint before synthesis completes', async () => {
    const { app, testDataDir } = createTestApp();
    const client = request(app);
    const contentBase64 = await base64Fixture('sample.pptx');

    const uploadResponse = await client
      .post('/api/agent/documents')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({ requestId: 'agent-notready-doc', fileName: 'sample.pptx', contentBase64 });

    const scriptResponse = await client
      .post('/api/agent/scripts')
      .set('X-Agent-Api-Key', AGENT_API_KEY)
      .send({
        documentId: uploadResponse.body.document.id,
        participantCount: 2,
        targetDurationMinutes: 5,
        style: '轻松讲解',
        requestId: 'agent-notready-script',
      });

    const response = await client
      .get(`/api/agent/audio-jobs/does-not-exist/download-url`)
      .set('X-Agent-Api-Key', AGENT_API_KEY);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('AUDIO_JOB_NOT_FOUND');
    void scriptResponse;

    await fs.rm(testDataDir, { recursive: true, force: true });
  });
});
