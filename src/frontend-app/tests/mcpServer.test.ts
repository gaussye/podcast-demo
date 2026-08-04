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
// The Streamable HTTP transport requires the client to advertise it can accept either
// content type before it will process a request.
const MCP_ACCEPT_HEADER = 'application/json, text/event-stream';

function createTestApp(options: { agentApiKey?: string | undefined } = { agentApiKey: AGENT_API_KEY }) {
  const testDataDir = path.join(process.cwd(), '.data', `vitest-mcp-${Date.now()}-${Math.random()}`);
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

function mcpRequest(app: import('express').Express, body: unknown) {
  return request(app)
    .post('/mcp')
    .set('X-Agent-Api-Key', AGENT_API_KEY)
    .set('Accept', MCP_ACCEPT_HEADER)
    .set('Content-Type', 'application/json')
    .send(body);
}

// The Streamable HTTP transport replies with a single Server-Sent Events frame
// (`event: message\ndata: {...}`) rather than a bare JSON body, even for one-shot
// request/response exchanges like tools/list and tools/call. Extract the JSON-RPC
// envelope from the `data:` line.
function parseMcpResponseBody(rawText: string): { result?: Record<string, unknown>; error?: Record<string, unknown> } {
  const dataLine = rawText
    .split('\n')
    .find((line) => line.startsWith('data:'));
  if (!dataLine) {
    throw new Error(`No SSE data line found in MCP response: ${rawText}`);
  }
  return JSON.parse(dataLine.slice('data:'.length).trim());
}

async function callTool(app: import('express').Express, name: string, args: unknown, id = 1) {
  const response = await mcpRequest(app, {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  return { status: response.status, body: parseMcpResponseBody(response.text) };
}

describe('MCP (Model Context Protocol) endpoint', () => {
  it('fails closed with 503 when no agent API key is configured', async () => {
    const { app } = createTestApp({ agentApiKey: undefined });
    const response = await request(app)
      .post('/mcp')
      .set('Accept', MCP_ACCEPT_HEADER)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('AGENT_API_NOT_CONFIGURED');
  });

  it('rejects requests missing the X-Agent-Api-Key header', async () => {
    const { app } = createTestApp();
    const response = await request(app)
      .post('/mcp')
      .set('Accept', MCP_ACCEPT_HEADER)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('AGENT_API_KEY_INVALID');
  });

  it('returns 405 for GET and DELETE (stateless transport has no session to attach to)', async () => {
    const { app } = createTestApp();
    const getResponse = await request(app).get('/mcp').set('X-Agent-Api-Key', AGENT_API_KEY);
    const deleteResponse = await request(app).delete('/mcp').set('X-Agent-Api-Key', AGENT_API_KEY);

    expect(getResponse.status).toBe(405);
    expect(deleteResponse.status).toBe(405);
  });

  it('lists all eight registered tools via tools/list', async () => {
    const { app } = createTestApp();
    const response = await mcpRequest(app, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });

    expect(response.status).toBe(200);
    const body = parseMcpResponseBody(response.text);
    const toolNames = body.result.tools.map((tool: { name: string }) => tool.name);
    expect(toolNames.sort()).toEqual(
      [
        'confirm_script',
        'create_audio_job',
        'edit_script',
        'generate_script',
        'get_audio_download_url',
        'get_audio_job',
        'save_generated_script',
        'upload_document',
      ].sort(),
    );
    const saveTool = body.result.tools.find(
      (tool: { name: string }) => tool.name === 'save_generated_script',
    );
    expect(saveTool.inputSchema.properties.turnsJson.type).toBe('string');
    expect(saveTool.inputSchema.properties.turns).toBeUndefined();
  });

  it('saves a natively analyzed attachment script and preserves the confirmation gate', async () => {
    const { app, testDataDir } = createTestApp();
    const saveResponse = await callTool(app, 'save_generated_script', {
      requestId: 'mcp-native-script',
      sourceFileName: '产品培训.pdf',
      targetDurationMinutes: 5,
      style: '专业易懂',
      title: '产品培训播客',
      turnsJson: JSON.stringify([
        { speaker: 'host', text: '欢迎收听，今天我们讨论产品培训材料。' },
        { speaker: 'guest', text: '好的，我们先梳理最重要的客户价值。' },
      ]),
    });

    expect(saveResponse.body.result.isError).toBe(false);
    const saved = JSON.parse(saveResponse.body.result.content[0].text);
    expect(saved.script.confirmed).toBe(false);
    expect(saved.script.documentId).toBe(saved.document.id);
    expect(saved.document.sizeBytes).toBe(0);

    const blockedAudioResponse = await callTool(app, 'create_audio_job', {
      documentId: saved.document.id,
      scriptId: saved.script.id,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'mcp-native-audio-before-confirm',
    });
    expect(blockedAudioResponse.body.result.isError).toBe(true);
    expect(JSON.parse(blockedAudioResponse.body.result.content[0].text).error.code).toBe(
      'SCRIPT_NOT_CONFIRMED',
    );

    const replayResponse = await callTool(app, 'save_generated_script', {
      requestId: 'mcp-native-script',
      sourceFileName: '产品培训.pdf',
      targetDurationMinutes: 5,
      style: '专业易懂',
      title: '不应覆盖原标题',
      turnsJson: JSON.stringify([
        { speaker: 'host', text: '重复调用。' },
        { speaker: 'guest', text: '不应覆盖。' },
      ]),
    });
    const replayed = JSON.parse(replayResponse.body.result.content[0].text);
    expect(replayed.reused).toBe(true);
    expect(replayed.script.id).toBe(saved.script.id);
    expect(replayed.script.title).toBe('产品培训播客');

    await fs.rm(testDataDir, { recursive: true, force: true });
  });

  it('rejects a generated script that does not contain both speakers', async () => {
    const { app } = createTestApp();
    const response = await callTool(app, 'save_generated_script', {
      requestId: 'mcp-invalid-native-script',
      sourceFileName: '产品培训.pdf',
      targetDurationMinutes: 5,
      style: '专业易懂',
      title: '无效脚本',
      turnsJson: JSON.stringify([
        { speaker: 'host', text: '第一段。' },
        { speaker: 'host', text: '第二段。' },
      ]),
    });

    expect(response.body.result.isError).toBe(true);
  });

  it('returns an actionable error when turnsJson is not valid JSON', async () => {
    const { app } = createTestApp();
    const response = await callTool(app, 'save_generated_script', {
      requestId: 'mcp-invalid-turns-json',
      sourceFileName: '产品培训.pdf',
      targetDurationMinutes: 5,
      style: '专业易懂',
      title: '无效脚本',
      turnsJson: '[{"speaker":"host","text":"缺少结尾括号"}',
    });

    expect(response.body.result.isError).toBe(true);
    expect(JSON.parse(response.body.result.content[0].text).error.code).toBe(
      'INVALID_TURNS_JSON',
    );
  });

  it('isolates save_generated_script idempotency from generate_script request IDs', async () => {
    const { app, testDataDir } = createTestApp();
    const contentBase64 = await base64Fixture('sample.pdf');
    const uploadResponse = await callTool(app, 'upload_document', {
      requestId: 'shared-tool-request',
      fileName: 'sample.pdf',
      contentBase64,
    });
    const uploaded = JSON.parse(uploadResponse.body.result.content[0].text);

    const generatedResponse = await callTool(app, 'generate_script', {
      documentId: uploaded.document.id,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '后端生成',
      requestId: 'shared-tool-request',
    });
    const generated = JSON.parse(generatedResponse.body.result.content[0].text);

    const importedResponse = await callTool(app, 'save_generated_script', {
      requestId: 'shared-tool-request',
      sourceFileName: '原生分析.pdf',
      targetDurationMinutes: 10,
      style: '原生分析',
      title: '独立导入脚本',
      turnsJson: JSON.stringify([
        { speaker: 'host', text: '这是原生分析产生的主持人台词。' },
        { speaker: 'guest', text: '它不应复用另一个工具产生的脚本。' },
      ]),
    });
    const imported = JSON.parse(importedResponse.body.result.content[0].text);

    expect(imported.reused).toBe(false);
    expect(imported.script.id).not.toBe(generated.script.id);
    expect(imported.script.title).toBe('独立导入脚本');
    expect(imported.document.id).not.toBe(uploaded.document.id);

    await fs.rm(testDataDir, { recursive: true, force: true });
  });

  it('runs the full upload -> generate -> edit -> confirm -> synthesize -> download flow via tools/call', async () => {
    // Involves 8+ sequential MCP round trips (each spinning up a fresh McpServer +
    // transport, matching production behavior) plus audio-job polling; the default 5s
    // vitest timeout is sometimes too tight under load, mirroring the equivalent
    // agentRoutes.test.ts end-to-end test's need for headroom.
    const { app, testDataDir } = createTestApp();
    const contentBase64 = await base64Fixture('sample.pptx');

    const uploadResponse = await callTool(app, 'upload_document', {
      requestId: 'mcp-flow-doc',
      fileName: 'sample.pptx',
      contentBase64,
    });
    expect(uploadResponse.status).toBe(200);
    const uploadPayload = JSON.parse(uploadResponse.body.result.content[0].text);
    expect(uploadResponse.body.result.isError).toBe(false);
    const documentId = uploadPayload.document.id;
    expect(documentId).toBeTruthy();

    const scriptResponse = await callTool(app, 'generate_script', {
      documentId,
      participantCount: 2,
      targetDurationMinutes: 5,
      style: '轻松讲解',
      requestId: 'mcp-flow-script',
    });
    expect(scriptResponse.body.result.isError).toBe(false);
    const scriptPayload = JSON.parse(scriptResponse.body.result.content[0].text);
    const scriptId = scriptPayload.script.id;
    expect(scriptId).toBeTruthy();

    const editResponse = await callTool(app, 'edit_script', {
      scriptId,
      requestId: 'mcp-flow-edit',
      title: 'MCP 编辑后的标题',
    });
    expect(editResponse.body.result.isError).toBe(false);
    const editPayload = JSON.parse(editResponse.body.result.content[0].text);
    expect(editPayload.script.title).toBe('MCP 编辑后的标题');

    const confirmResponse = await callTool(app, 'confirm_script', {
      scriptId,
      requestId: 'mcp-flow-confirm',
    });
    expect(confirmResponse.body.result.isError).toBe(false);

    const audioResponse = await callTool(app, 'create_audio_job', {
      documentId,
      scriptId,
      hostVoice: 'zh-CN-XiaoxiaoNeural',
      guestVoice: 'zh-CN-YunxiNeural',
      requestId: 'mcp-flow-audio',
    });
    expect(audioResponse.body.result.isError).toBe(false);
    const audioPayload = JSON.parse(audioResponse.body.result.content[0].text);
    let audioJob = audioPayload.audioJob;
    expect(audioJob.id).toBeTruthy();

    for (let attempt = 0; attempt < 20 && audioJob.status === 'audio_pending'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const pollResponse = await callTool(app, 'get_audio_job', { audioJobId: audioJob.id });
      audioJob = JSON.parse(pollResponse.body.result.content[0].text).audioJob;
    }
    expect(audioJob.status).toBe('audio_ready');

    const downloadResponse = await callTool(app, 'get_audio_download_url', {
      audioJobId: audioJob.id,
    });
    expect(downloadResponse.body.result.isError).toBe(false);
    const downloadPayload = JSON.parse(downloadResponse.body.result.content[0].text);
    expect(typeof downloadPayload.downloadUrl).toBe('string');
    expect(downloadPayload.downloadUrl.length).toBeGreaterThan(0);

    await fs.rm(testDataDir, { recursive: true, force: true });
  });

  it('surfaces a validation failure (missing required field) as an isError tool result rather than a protocol error', async () => {
    const { app } = createTestApp();
    const response = await callTool(app, 'generate_script', {
      documentId: 'does-not-exist',
      participantCount: 2,
      targetDurationMinutes: 5,
      // style intentionally omitted
      requestId: 'mcp-invalid-script',
    });

    expect(response.status).toBe(200);
    expect(response.body.result.isError).toBe(true);
  });

  it('surfaces confirm_script called before generate_script as an isError result (not a 500)', async () => {
    const { app } = createTestApp();
    const response = await callTool(app, 'confirm_script', {
      scriptId: 'script_does_not_exist',
      requestId: 'mcp-missing-script-confirm',
    });

    expect(response.status).toBe(200);
    expect(response.body.result.isError).toBe(true);
  });
});
