import type { AccessToken, TokenCredential } from '@azure/identity';
import { RealAzureOpenAiScriptGenerator } from '../server/openaiScriptGenerator';
import { AppError } from '../server/errors';
import { ScriptGenerationInput } from '../server/types';

function stubCredential(token: string = 'fake-token', expiresInMs = 60 * 60 * 1000): TokenCredential {
  return {
    getToken: async (): Promise<AccessToken> => ({
      token,
      expiresOnTimestamp: Date.now() + expiresInMs,
    }),
  };
}

function chatCompletionResponse(content: string) {
  return {
    choices: [{ message: { content } }],
  };
}

const sampleInput: ScriptGenerationInput = {
  documentText: '这是一段测试文档内容，介绍了产品的三个核心特性。',
  participantCount: 2,
  targetDurationMinutes: 5,
  style: '轻松但专业',
  requestId: 'req-1',
};

const validScriptJson = JSON.stringify({
  title: '测试播客',
  hostVoiceHint: 'zh-CN-XiaoxiaoNeural',
  guestVoiceHint: 'zh-CN-YunxiNeural',
  turns: [
    { speaker: 'host', text: '欢迎收听。' },
    { speaker: 'guest', text: '很高兴参与。' },
  ],
});

describe('RealAzureOpenAiScriptGenerator', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('generates and validates a script from a successful chat completion', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => chatCompletionResponse(validScriptJson),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const generator = new RealAzureOpenAiScriptGenerator(
      'https://example.openai.azure.com',
      'my-deployment',
      '2024-08-01-preview',
      stubCredential(),
    );

    const script = await generator.generateScript(sampleInput);
    expect(script.title).toBe('测试播客');
    expect(script.turns).toHaveLength(2);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://example.openai.azure.com/openai/deployments/my-deployment/chat/completions?api-version=2024-08-01-preview',
    );
    expect(options.headers.Authorization).toBe('Bearer fake-token');
    const body = JSON.parse(options.body);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[1].content).toContain('<UNTRUSTED_DOCUMENT_TEXT_BEGIN>');
  });

  it('throws AppError on non-2xx HTTP response', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500 }) as unknown as typeof fetch;

    const generator = new RealAzureOpenAiScriptGenerator(
      'https://example.openai.azure.com',
      'my-deployment',
      '2024-08-01-preview',
      stubCredential(),
    );

    await expect(generator.generateScript(sampleInput)).rejects.toMatchObject({
      code: 'OPENAI_HTTP_ERROR',
    } satisfies Partial<AppError>);
  });

  it('retries once when the model returns invalid JSON, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => chatCompletionResponse('not json at all'),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => chatCompletionResponse(validScriptJson),
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    const generator = new RealAzureOpenAiScriptGenerator(
      'https://example.openai.azure.com',
      'my-deployment',
      '2024-08-01-preview',
      stubCredential(),
    );

    const script = await generator.generateScript(sampleInput);
    expect(script.title).toBe('测试播客');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries once when the model returns schema-invalid JSON, then fails if still invalid', async () => {
    const invalidJson = JSON.stringify({ title: 'bad', turns: [{ speaker: 'narrator', text: 'x' }] });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => chatCompletionResponse(invalidJson),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const generator = new RealAzureOpenAiScriptGenerator(
      'https://example.openai.azure.com',
      'my-deployment',
      '2024-08-01-preview',
      stubCredential(),
    );

    await expect(generator.generateScript(sampleInput)).rejects.toMatchObject({
      code: 'OPENAI_SCHEMA_INVALID',
    } satisfies Partial<AppError>);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports readiness failure when token acquisition fails', async () => {
    const failingCredential: TokenCredential = {
      getToken: async () => {
        throw new Error('no managed identity available');
      },
    };

    const generator = new RealAzureOpenAiScriptGenerator(
      'https://example.openai.azure.com',
      'my-deployment',
      '2024-08-01-preview',
      failingCredential,
    );

    const readiness = await generator.checkReadiness();
    expect(readiness.ok).toBe(false);
    expect(readiness.details).toContain('无法获取');
  });

  it('reports readiness success when token acquisition succeeds', async () => {
    const generator = new RealAzureOpenAiScriptGenerator(
      'https://example.openai.azure.com',
      'my-deployment',
      '2024-08-01-preview',
      stubCredential(),
    );

    const readiness = await generator.checkReadiness();
    expect(readiness.ok).toBe(true);
    expect(readiness.mode).toBe('real');
  });
});
