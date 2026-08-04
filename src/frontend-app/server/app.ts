import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createLogger } from './logger';
import { AppConfig, loadConfig } from './config';
import { AppError, isAppError, toErrorMessage } from './errors';
import { buildInternalBlobName, decodeUploadFileName, MAX_UPLOAD_BYTES, validateUploadedFile } from './fileValidation';
import { FileJobStore, InMemoryJobStore, JobStore } from './jobStore';
import { buildMcpServer } from './mcpServer';
import { MockScriptGenerator } from './mockWorkflow';
import {
  agentUploadDocumentRequestSchema,
  confirmScriptRequestSchema,
  createAudioJobRequestSchema,
  createScriptRequestSchema,
  importGeneratedScriptRequestSchema,
  podcastScriptSchema,
  updateScriptRequestSchema,
} from './schemas';
import { MockSpeechSynthesizer, RealAzureSpeechSynthesizer } from './speechClient';
import { LocalDiskBlobStore, RealAzureBlobStore, USER_DELEGATION_SAS_TTL_MS } from './storageClient';
import { buildPreviewText, extractTextFromDocument } from './textExtraction';
import {
  AudioJobRecord,
  BlobStore,
  DEFAULT_VOICE_LOCALE,
  DocumentRecord,
  PodcastScript,
  ScriptGenerator,
  ScriptRecord,
  SpeechSynthesizer,
  VOICE_LOCALES,
  VOICE_OPTIONS,
} from './types';
import { RealAzureOpenAiScriptGenerator } from './openaiScriptGenerator';

export interface AppDependencies {
  config: ReturnType<typeof loadConfig>;
  logger: ReturnType<typeof createLogger>;
  jobStore: JobStore;
  scriptGenerator: ScriptGenerator;
  speechSynthesizer: SpeechSynthesizer;
  blobStore: BlobStore;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
  },
});

// Base64-encoded documents inflate ~33% over their raw byte size, plus JSON envelope overhead.
// This dedicated parser (used only for POST /api/agent/documents) is sized for that, while the
// default express.json() below stays at a small, safe limit for every other JSON route.
const agentDocumentJsonParser = express.json({
  limit: Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 64 * 1024,
});

function timingSafeStringsEqual(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) {
    // Still perform a dummy comparison of equal length so a mismatched length doesn't
    // return measurably faster than a mismatched value.
    crypto.timingSafeEqual(bufferA, bufferA);
    return false;
  }

  return crypto.timingSafeEqual(bufferA, bufferB);
}

// Gates every /api/agent/* route used by the M365 Copilot Studio Agent's custom connector.
// Fails closed (503) when no key is configured, rather than silently allowing anonymous
// access — this endpoint group must never be reachable without an explicit, deliberately
// configured secret.
function requireAgentApiKey(config: AppConfig) {
  return (request: express.Request, _response: express.Response, next: express.NextFunction) => {
    if (!config.agentApiKey) {
      next(
        new AppError(
          503,
          'AGENT_API_NOT_CONFIGURED',
          'M365 Copilot Agent 接口尚未配置 API Key，暂不可用。',
        ),
      );
      return;
    }

    const provided = request.header('X-Agent-Api-Key');
    if (!provided || !timingSafeStringsEqual(provided, config.agentApiKey)) {
      next(new AppError(401, 'AGENT_API_KEY_INVALID', '缺少或无效的 X-Agent-Api-Key 请求头。'));
      return;
    }

    next();
  };
}

function now(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

function buildSafeDownloadFileName(documentId: string): string {
  return `podcast-${documentId}.mp3`;
}

function normalizeErrorMessage(message: string | undefined): string | undefined {
  if (!message) {
    return undefined;
  }

  return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

function serializeDocument(document: DocumentRecord) {
  return {
    id: document.id,
    requestId: document.requestId,
    status: document.status,
    originalFileName: document.originalFileName,
    fileType: document.fileType,
    sizeBytes: document.sizeBytes,
    previewText: document.previewText,
    textLength: document.extractedText.length,
    currentScriptId: document.currentScriptId,
    currentAudioJobId: document.currentAudioJobId,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    errorCode: document.errorCode,
    errorMessage: document.errorMessage,
  };
}

function serializeScript(script: ScriptRecord) {
  return {
    id: script.id,
    requestId: script.requestId,
    documentId: script.documentId,
    participantCount: script.participantCount,
    targetDurationMinutes: script.targetDurationMinutes,
    style: script.style,
    status: script.status,
    confirmed: script.confirmed,
    confirmedAt: script.confirmedAt,
    title: script.title,
    hostVoiceHint: script.hostVoiceHint,
    guestVoiceHint: script.guestVoiceHint,
    turns: script.turns,
    createdAt: script.createdAt,
    updatedAt: script.updatedAt,
    errorCode: script.errorCode,
    errorMessage: script.errorMessage,
  };
}

function serializeAudioJob(audioJob: AudioJobRecord) {
  return {
    id: audioJob.id,
    requestId: audioJob.requestId,
    documentId: audioJob.documentId,
    scriptId: audioJob.scriptId,
    status: audioJob.status,
    hostVoice: audioJob.hostVoice,
    guestVoice: audioJob.guestVoice,
    downloadUrl:
      audioJob.status === 'audio_ready' ? `/api/audio-jobs/${audioJob.id}/download` : null,
    downloadFileName: audioJob.downloadFileName,
    createdAt: audioJob.createdAt,
    updatedAt: audioJob.updatedAt,
    errorCode: audioJob.errorCode,
    errorMessage: audioJob.errorMessage,
  };
}

function resolveStaticDir(): string | null {
  const candidates = [
    path.resolve(__dirname, '..', 'client'),
    path.resolve(__dirname, '..', '..', 'dist', 'client'),
    path.resolve(process.cwd(), 'dist', 'client'),
  ];

  return candidates.find((candidate) => fs.existsSync(path.join(candidate, 'index.html'))) ?? null;
}

export function buildDefaultDependencies(): AppDependencies {
  const config = loadConfig();
  const logger = createLogger();
  const jobStore = new FileJobStore(path.join(config.dataDir, 'job-store.json'));
  const scriptGenerator =
    config.azureOpenAiEndpoint && config.azureOpenAiDeployment
      ? new RealAzureOpenAiScriptGenerator(
          config.azureOpenAiEndpoint,
          config.azureOpenAiDeployment,
          config.azureOpenAiApiVersion,
        )
      : new MockScriptGenerator();
  const speechSynthesizer =
    config.speechKey && config.speechRegion
      ? new RealAzureSpeechSynthesizer(config.speechKey, config.speechRegion)
      : new MockSpeechSynthesizer();
  const blobStore = config.storageAccountUrl
    ? new RealAzureBlobStore(config.storageAccountUrl)
    : new LocalDiskBlobStore(path.join(config.dataDir, 'blobs'));

  return {
    config,
    logger,
    jobStore,
    scriptGenerator,
    speechSynthesizer,
    blobStore,
  };
}

interface DocumentUploadInput {
  requestId: string;
  originalFileName: string;
  mimeType: string;
  buffer: Buffer;
}

interface DocumentUploadResult {
  document: DocumentRecord;
  reused: boolean;
}

// Shared by both the browser's multipart POST /api/documents and the M365 Copilot Agent's
// base64-JSON POST /api/agent/documents, so the two entry points never diverge in validation,
// storage, or text-extraction behavior — the exact same untrusted-input handling applies
// regardless of how the bytes arrived.
async function processDocumentUpload(
  dependencies: AppDependencies,
  input: DocumentUploadInput,
): Promise<DocumentUploadResult> {
  const { blobStore, jobStore, logger } = dependencies;
  const { requestId, originalFileName, mimeType, buffer } = input;

  const existingByRequestId = await jobStore.getDocumentByRequestId(requestId);
  if (existingByRequestId) {
    return { document: existingByRequestId, reused: true };
  }

  const fileType = await validateUploadedFile(originalFileName, mimeType, buffer);
  const documentId = newId('doc');
  const createdAt = now();
  const created = await jobStore.createDocumentIfAbsent(requestId, {
    id: documentId,
    requestId,
    status: 'uploaded',
    originalFileName,
    fileType,
    sizeBytes: buffer.length,
    extractedText: '',
    previewText: '',
    createdAt,
    updatedAt: createdAt,
  });

  if (!created.created) {
    return { document: created.record, reused: true };
  }

  logger.info(
    {
      event: 'upload_received',
      documentId,
      requestId,
      fileType,
      sizeBytes: buffer.length,
    },
    'upload_received',
  );

  try {
    const storage = await blobStore.writeBuffer(
      'documents',
      buildInternalBlobName(documentId, fileType),
      buffer,
      mimeType,
    );
    const extractedText = await extractTextFromDocument(fileType, buffer);
    const previewText = buildPreviewText(extractedText);

    const updated = await jobStore.updateDocument(documentId, (document) => ({
      ...document,
      storage,
      extractedText,
      previewText,
      updatedAt: now(),
      status: 'uploaded',
      errorCode: undefined,
      errorMessage: undefined,
    }));

    logger.info(
      {
        event: 'upload_succeeded',
        documentId,
        textLength: extractedText.length,
      },
      'upload_succeeded',
    );

    return { document: updated, reused: false };
  } catch (error) {
    await jobStore.updateDocument(documentId, (document) => ({
      ...document,
      status: 'failed',
      updatedAt: now(),
      errorCode: isAppError(error) ? error.code : 'DOCUMENT_PROCESSING_FAILED',
      errorMessage: normalizeErrorMessage(toErrorMessage(error)),
    }));
    logger.error(
      {
        event: 'upload_failed',
        documentId,
        requestId,
        error: normalizeErrorMessage(toErrorMessage(error)),
      },
      'upload_failed',
    );
    throw error;
  }
}

async function synthesizeAudioJob(
  dependencies: AppDependencies,
  audioJob: AudioJobRecord,
  script: PodcastScript,
): Promise<void> {
  const { blobStore, jobStore, logger, speechSynthesizer } = dependencies;

  try {
    logger.info(
      {
        event: 'audio_job_started',
        audioJobId: audioJob.id,
        documentId: audioJob.documentId,
        scriptId: audioJob.scriptId,
      },
      'audio_job_started',
    );

    const audioBuffer = await speechSynthesizer.synthesizeScript({
      script,
      hostVoice: audioJob.hostVoice,
      guestVoice: audioJob.guestVoice,
    });
    const audioReference = await blobStore.writeBuffer(
      'audio',
      `${audioJob.id}.mp3`,
      audioBuffer,
      'audio/mpeg',
    );

    await jobStore.updateAudioJob(audioJob.id, (current) => ({
      ...current,
      status: 'audio_ready',
      audio: audioReference,
      updatedAt: now(),
    }));
    await jobStore.updateDocument(audioJob.documentId, (document) => ({
      ...document,
      status: 'audio_ready',
      currentAudioJobId: audioJob.id,
      updatedAt: now(),
      errorCode: undefined,
      errorMessage: undefined,
    }));

    logger.info(
      {
        event: 'audio_job_completed',
        audioJobId: audioJob.id,
        documentId: audioJob.documentId,
        scriptId: audioJob.scriptId,
        byteLength: audioBuffer.length,
      },
      'audio_job_completed',
    );
  } catch (error) {
    const message = normalizeErrorMessage(toErrorMessage(error));
    await jobStore.updateAudioJob(audioJob.id, (current) => ({
      ...current,
      status: 'failed',
      updatedAt: now(),
      errorCode: isAppError(error) ? error.code : 'AUDIO_JOB_FAILED',
      errorMessage: message,
    }));
    // Revert the document back to 'script_confirmed' (its pre-audio-job state) rather than
    // 'failed': audio synthesis errors are frequently transient (Speech throttling, network
    // blips) and the confirmed script is still perfectly valid. Audio job creation requires
    // document.status === 'script_confirmed' (see createAudioJobCreateHandler), so leaving
    // 'failed' here would permanently block every retry -- including a fresh request with a
    // new requestId -- forcing the user to re-upload the whole document just to try again.
    await jobStore.updateDocument(audioJob.documentId, (document) => ({
      ...document,
      status: 'script_confirmed',
      updatedAt: now(),
      errorCode: isAppError(error) ? error.code : 'AUDIO_JOB_FAILED',
      errorMessage: message,
    }));
    logger.error(
      {
        event: 'audio_job_failed',
        audioJobId: audioJob.id,
        documentId: audioJob.documentId,
        scriptId: audioJob.scriptId,
        error: message,
      },
      'audio_job_failed',
    );
  }
}

type RouteHandler = (
  request: express.Request,
  response: express.Response,
  next: express.NextFunction,
) => Promise<void>;

// The following `create*Handler` factories hold the core business logic for scripts and audio
// jobs. Each is mounted twice by createApp(): once under the plain, unauthenticated /api/*
// prefix used by the browser web app, and once under /api/agent/* (behind requireAgentApiKey)
// used by the M365 Copilot Studio Agent's custom connector. This keeps validation, idempotency,
// prompt-injection defenses, and audit logging identical across both entry points — nothing is
// reimplemented or allowed to drift between them.

function createScriptCreateHandler(dependencies: AppDependencies): RouteHandler {
  const { jobStore, logger, scriptGenerator } = dependencies;

  return async (request, response, next) => {
    try {
      const input = createScriptRequestSchema.parse(request.body);
      const existing = await jobStore.getScriptByRequestId(input.requestId);
      if (existing) {
        if (existing.status === 'failed') {
          throw new AppError(
            502,
            existing.errorCode ?? 'SCRIPT_GENERATION_FAILED',
            existing.errorMessage ?? '脚本生成失败，请更换 requestId 后重试。',
          );
        }
        response.json({ script: serializeScript(existing), reused: true });
        return;
      }

      const document = await jobStore.getDocument(input.documentId);
      if (!document) {
        throw new AppError(404, 'DOCUMENT_NOT_FOUND', '找不到对应文档。');
      }
      if (document.status === 'failed') {
        throw new AppError(409, 'DOCUMENT_FAILED', '文档当前处于失败状态，无法生成脚本。');
      }
      if (document.status === 'script_confirmed' || document.status === 'audio_pending') {
        throw new AppError(409, 'SCRIPT_ALREADY_CONFIRMED', '脚本已确认，不能重新生成。');
      }

      const createdAt = now();
      const created = await jobStore.createScriptIfAbsent(input.requestId, {
        id: newId('script'),
        requestId: input.requestId,
        documentId: input.documentId,
        participantCount: input.participantCount,
        targetDurationMinutes: input.targetDurationMinutes,
        style: input.style,
        title: '脚本生成中',
        turns: [
          { speaker: 'host', text: '脚本生成中，请稍候。' },
          { speaker: 'guest', text: '脚本生成中，请稍候。' },
        ],
        status: 'pending',
        confirmed: false,
        createdAt,
        updatedAt: createdAt,
      });

      if (!created.created) {
        response.json({ script: serializeScript(created.record), reused: true });
        return;
      }

      logger.info(
        {
          event: 'script_generation_requested',
          documentId: document.id,
          scriptId: created.record.id,
          requestId: input.requestId,
          textLength: document.extractedText.length,
          styleLength: input.style.length,
        },
        'script_generation_requested',
      );

      try {
        const generatedScript = podcastScriptSchema.parse(
          await scriptGenerator.generateScript({
            documentText: document.extractedText,
            participantCount: input.participantCount,
            targetDurationMinutes: input.targetDurationMinutes,
            style: input.style,
            requestId: input.requestId,
          }),
        );
        const updated = await jobStore.updateScript(created.record.id, (script) => ({
          ...script,
          ...generatedScript,
          status: 'ready',
          updatedAt: now(),
          errorCode: undefined,
          errorMessage: undefined,
        }));
        await jobStore.updateDocument(document.id, (current) => ({
          ...current,
          status: 'script_generated',
          currentScriptId: updated.id,
          updatedAt: now(),
          errorCode: undefined,
          errorMessage: undefined,
        }));

        logger.info(
          {
            event: 'script_generation_succeeded',
            documentId: document.id,
            scriptId: updated.id,
            turnCount: updated.turns.length,
          },
          'script_generation_succeeded',
        );

        response.status(201).json({ script: serializeScript(updated) });
      } catch (error) {
        await jobStore.updateScript(created.record.id, (script) => ({
          ...script,
          status: 'failed',
          updatedAt: now(),
          errorCode: isAppError(error) ? error.code : 'SCRIPT_GENERATION_FAILED',
          errorMessage: normalizeErrorMessage(toErrorMessage(error)),
        }));
        // Deliberately do NOT flip the document's own status to 'failed' here: script
        // generation failures are commonly transient (model rate limits/429s, momentary
        // Azure OpenAI errors) and must stay retryable. `document.status === 'failed'` is
        // reserved for permanent upload/extraction failures (see processDocumentUpload) and
        // permanently blocks all future script-generation attempts for this document, so
        // setting it here would brick an otherwise-fine document after one transient error.
        // We still record the error on the document for diagnostics/audit visibility.
        await jobStore.updateDocument(document.id, (current) => ({
          ...current,
          updatedAt: now(),
          errorCode: isAppError(error) ? error.code : 'SCRIPT_GENERATION_FAILED',
          errorMessage: normalizeErrorMessage(toErrorMessage(error)),
        }));
        logger.error(
          {
            event: 'script_generation_failed',
            documentId: document.id,
            scriptId: created.record.id,
            error: normalizeErrorMessage(toErrorMessage(error)),
          },
          'script_generation_failed',
        );
        throw error;
      }
    } catch (error) {
      next(error);
    }
  };
}

function createGeneratedScriptImportHandler(dependencies: AppDependencies): RouteHandler {
  const { jobStore, logger } = dependencies;

  return async (request, response, next) => {
    try {
      const input = importGeneratedScriptRequestSchema.parse(request.body);
      // Isolate this workflow's idempotency records from upload_document/generate_script even if
      // an agent accidentally reuses the same external requestId across different tools.
      const idempotencyRequestId = `generated-script:${input.requestId}`;
      const existingScript = await jobStore.getScriptByRequestId(idempotencyRequestId);
      if (existingScript) {
        const existingDocument = await jobStore.getDocument(existingScript.documentId);
        response.json({
          document: existingDocument ? serializeDocument(existingDocument) : undefined,
          script: serializeScript(existingScript),
          reused: true,
        });
        return;
      }

      const sourceFileName =
        path.basename(input.sourceFileName).replace(/[\u0000-\u001f\u007f]/g, '_').trim() ||
        'uploaded-document.pdf';
      const fileType = path.extname(sourceFileName).toLowerCase() === '.pptx' ? 'pptx' : 'pdf';
      const createdAt = now();
      const documentId = newId('document');
      const scriptId = newId('script');

      const documentResult = await jobStore.createDocumentIfAbsent(idempotencyRequestId, {
        id: documentId,
        requestId: input.requestId,
        status: 'script_generated',
        originalFileName: sourceFileName,
        fileType,
        sizeBytes: 0,
        extractedText: '',
        previewText: '脚本由 Copilot Studio 对话模型直接分析附件后生成；后端未接收或保存原始文件。',
        createdAt,
        updatedAt: createdAt,
        currentScriptId: scriptId,
      });

      const scriptResult = await jobStore.createScriptIfAbsent(idempotencyRequestId, {
        id: scriptId,
        requestId: input.requestId,
        documentId: documentResult.record.id,
        participantCount: 2,
        targetDurationMinutes: input.targetDurationMinutes,
        style: input.style,
        title: input.title,
        hostVoiceHint: input.hostVoiceHint,
        guestVoiceHint: input.guestVoiceHint,
        turns: input.turns,
        status: 'ready',
        confirmed: false,
        createdAt,
        updatedAt: createdAt,
      });

      const document = await jobStore.updateDocument(documentResult.record.id, (current) => ({
        ...current,
        status: 'script_generated',
        currentScriptId: scriptResult.record.id,
        updatedAt: now(),
      }));

      logger.info(
        {
          event: 'generated_script_imported',
          documentId: document.id,
          scriptId: scriptResult.record.id,
          requestId: input.requestId,
          sourceFileType: fileType,
          turnCount: scriptResult.record.turns.length,
          totalCharacters: scriptResult.record.turns.reduce(
            (sum, turn) => sum + turn.text.length,
            0,
          ),
        },
        'generated_script_imported',
      );

      response.status(201).json({
        document: serializeDocument(document),
        script: serializeScript(scriptResult.record),
        reused: false,
      });
    } catch (error) {
      next(error);
    }
  };
}

function createScriptUpdateHandler(dependencies: AppDependencies): RouteHandler {
  const { jobStore, logger } = dependencies;

  return async (request, response, next) => {
    try {
      const input = updateScriptRequestSchema.parse(request.body);
      const mutationTarget = await jobStore.getMutationTarget('script:update', input.requestId);
      if (mutationTarget?.entityType === 'script') {
        const existing = await jobStore.getScript(mutationTarget.entityId);
        if (existing) {
          response.json({ script: serializeScript(existing), reused: true });
          return;
        }
      }

      const script = await jobStore.getScript(String(request.params.id));
      if (!script) {
        throw new AppError(404, 'SCRIPT_NOT_FOUND', '找不到对应脚本。');
      }
      if (script.confirmed) {
        throw new AppError(409, 'SCRIPT_ALREADY_CONFIRMED', '脚本已确认，不能再修改。');
      }

      const updated = await jobStore.updateScript(script.id, (current) => ({
        ...current,
        title: input.title ?? current.title,
        turns: input.turns ?? current.turns,
        updatedAt: now(),
      }));
      await jobStore.markMutationHandled('script:update', input.requestId, 'script', script.id);

      logger.info(
        {
          event: 'script_edited',
          scriptId: script.id,
          documentId: script.documentId,
          turnCount: updated.turns.length,
        },
        'script_edited',
      );

      response.json({ script: serializeScript(updated) });
    } catch (error) {
      next(error);
    }
  };
}

function createScriptConfirmHandler(dependencies: AppDependencies): RouteHandler {
  const { jobStore, logger } = dependencies;

  return async (request, response, next) => {
    try {
      const input = confirmScriptRequestSchema.parse(request.body);
      const mutationTarget = await jobStore.getMutationTarget('script:confirm', input.requestId);
      if (mutationTarget?.entityType === 'script') {
        const existing = await jobStore.getScript(mutationTarget.entityId);
        if (existing) {
          response.json({ script: serializeScript(existing), reused: true });
          return;
        }
      }

      const script = await jobStore.getScript(String(request.params.id));
      if (!script) {
        throw new AppError(404, 'SCRIPT_NOT_FOUND', '找不到对应脚本。');
      }

      const confirmed = script.confirmed
        ? script
        : await jobStore.updateScript(script.id, (current) => ({
            ...current,
            confirmed: true,
            confirmedAt: now(),
            updatedAt: now(),
          }));
      await jobStore.updateDocument(script.documentId, (document) => ({
        ...document,
        status: 'script_confirmed',
        currentScriptId: script.id,
        updatedAt: now(),
      }));
      await jobStore.markMutationHandled('script:confirm', input.requestId, 'script', script.id);

      logger.info(
        {
          event: 'script_confirmed',
          scriptId: script.id,
          documentId: script.documentId,
        },
        'script_confirmed',
      );

      response.json({ script: serializeScript(confirmed) });
    } catch (error) {
      next(error);
    }
  };
}

function createAudioJobCreateHandler(dependencies: AppDependencies): RouteHandler {
  const { jobStore, logger } = dependencies;

  return async (request, response, next) => {
    try {
      const input = createAudioJobRequestSchema.parse(request.body);
      const existing = await jobStore.getAudioJobByRequestId(input.requestId);
      if (existing) {
        response.json({ audioJob: serializeAudioJob(existing), reused: true });
        return;
      }

      const [document, script] = await Promise.all([
        jobStore.getDocument(input.documentId),
        jobStore.getScript(input.scriptId),
      ]);
      if (!document) {
        throw new AppError(404, 'DOCUMENT_NOT_FOUND', '找不到对应文档。');
      }
      if (!script) {
        throw new AppError(404, 'SCRIPT_NOT_FOUND', '找不到对应脚本。');
      }
      if (!script.confirmed) {
        // Gate solely on the script's own confirmed flag -- which never reverts once set -- not
        // on document.status. document.status is a display-only "latest stage" marker that moves
        // to 'audio_pending'/'audio_ready' after the first successful job, so gating on
        // `=== 'script_confirmed'` incorrectly blocked every subsequent regeneration attempt for
        // an already-confirmed script (e.g. trying a different voice, or simply generating again).
        throw new AppError(403, 'SCRIPT_NOT_CONFIRMED', '请先明确确认脚本，再生成音频。');
      }
      if (script.documentId !== document.id) {
        throw new AppError(400, 'SCRIPT_DOCUMENT_MISMATCH', '脚本与文档不匹配。');
      }

      const createdAt = now();
      const created = await jobStore.createAudioJobIfAbsent(input.requestId, {
        id: newId('audio'),
        requestId: input.requestId,
        documentId: document.id,
        scriptId: script.id,
        status: 'audio_pending',
        hostVoice: input.hostVoice,
        guestVoice: input.guestVoice,
        downloadFileName: buildSafeDownloadFileName(document.id),
        createdAt,
        updatedAt: createdAt,
      });

      if (!created.created) {
        response.json({ audioJob: serializeAudioJob(created.record), reused: true });
        return;
      }

      await jobStore.updateDocument(document.id, (current) => ({
        ...current,
        status: 'audio_pending',
        currentAudioJobId: created.record.id,
        updatedAt: now(),
      }));

      void synthesizeAudioJob(dependencies, created.record, script);

      response.status(202).json({ audioJob: serializeAudioJob(created.record) });
    } catch (error) {
      next(error);
    }
  };
}

function createAudioJobGetHandler(dependencies: AppDependencies): RouteHandler {
  const { jobStore } = dependencies;

  return async (request, response, next) => {
    try {
      const audioJob = await jobStore.getAudioJob(String(request.params.id));
      if (!audioJob) {
        throw new AppError(404, 'AUDIO_JOB_NOT_FOUND', '找不到对应音频任务。');
      }

      response.json({ audioJob: serializeAudioJob(audioJob) });
    } catch (error) {
      next(error);
    }
  };
}

// Lists every audio job generated for a document (newest first) so the browser UI can render
// full generation history instead of only the single most recently created job.
function createDocumentAudioJobsListHandler(dependencies: AppDependencies): RouteHandler {
  const { jobStore } = dependencies;

  return async (request, response, next) => {
    try {
      const documentId = String(request.params.id);
      const document = await jobStore.getDocument(documentId);
      if (!document) {
        throw new AppError(404, 'DOCUMENT_NOT_FOUND', '找不到对应文档。');
      }

      const audioJobs = await jobStore.listAudioJobsByDocument(documentId);
      response.json({ audioJobs: audioJobs.map(serializeAudioJob) });
    } catch (error) {
      next(error);
    }
  };
}

// Only used by the M365 Copilot Studio Agent (POST /api/agent/documents): decodes the base64
// body and hands it to the same processDocumentUpload() pipeline the browser's multipart route
// uses, so file-type/signature validation, private storage, and text extraction are identical.
function createAgentDocumentUploadHandler(dependencies: AppDependencies): RouteHandler {
  return async (request, response, next) => {
    try {
      const input = agentUploadDocumentRequestSchema.parse(request.body);
      const buffer = Buffer.from(input.contentBase64, 'base64');
      if (buffer.length === 0) {
        throw new AppError(400, 'UPLOAD_EMPTY', '上传文件不能为空。');
      }
      if (buffer.length > MAX_UPLOAD_BYTES) {
        throw new AppError(
          413,
          'UPLOAD_TOO_LARGE',
          `文件大小不能超过 ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB。`,
        );
      }

      const result = await processDocumentUpload(dependencies, {
        requestId: input.requestId,
        originalFileName: input.fileName,
        // Base64 JSON uploads carry no browser-supplied MIME type; validateUploadedFile()
        // falls back to the file's own magic-byte signature, which is what actually gates
        // acceptance, so a generic placeholder here is safe.
        mimeType: 'application/octet-stream',
        buffer,
      });
      response
        .status(result.reused ? 200 : 201)
        .json({ document: serializeDocument(result.document), reused: result.reused });
    } catch (error) {
      next(error);
    }
  };
}

// Only used by the M365 Copilot Studio Agent (GET /api/agent/audio-jobs/:id/download-url):
// returns the SAS URL as a JSON string (instead of a 302 redirect) so a Copilot Studio Topic
// can bind it to an Adaptive Card's Action.OpenUrl button.
function createAgentDownloadUrlHandler(dependencies: AppDependencies): RouteHandler {
  const { blobStore, jobStore, logger } = dependencies;

  return async (request, response, next) => {
    try {
      const audioJob = await jobStore.getAudioJob(String(request.params.id));
      if (!audioJob) {
        throw new AppError(404, 'AUDIO_JOB_NOT_FOUND', '找不到对应音频任务。');
      }
      if (audioJob.status !== 'audio_ready' || !audioJob.audio) {
        throw new AppError(409, 'AUDIO_NOT_READY', '音频尚未生成完成。');
      }

      const signedUrl = await blobStore.getDownloadUrl(audioJob.audio, audioJob.downloadFileName);

      logger.info(
        {
          event: 'agent_download_url_issued',
          audioJobId: audioJob.id,
          documentId: audioJob.documentId,
        },
        'agent_download_url_issued',
      );

      if (signedUrl) {
        response.json({
          downloadUrl: signedUrl,
          expiresAt: new Date(Date.now() + USER_DELEGATION_SAS_TTL_MS).toISOString(),
        });
        return;
      }

      // Local/dev fallback when no real Azure Blob Storage is configured: point at the
      // existing browser redirect endpoint, which has no real expiry in that mode.
      const fallbackUrl = `${request.protocol}://${request.get('host')}/api/audio-jobs/${audioJob.id}/download`;
      response.json({ downloadUrl: fallbackUrl, expiresAt: null });
    } catch (error) {
      next(error);
    }
  };
}

export function createApp(overrides: Partial<AppDependencies> = {}) {
  const defaults = buildDefaultDependencies();
  const dependencies: AppDependencies = {
    ...defaults,
    ...overrides,
  };

  const { blobStore, config, jobStore, logger, scriptGenerator, speechSynthesizer } =
    dependencies;
  const app = express();

  // POST /api/agent/documents needs the larger agentDocumentJsonParser (base64 uploads
  // inflate ~33% over MAX_UPLOAD_BYTES) instead of this default 2mb limit. It must be
  // excluded here so the default parser doesn't already reject the body before the
  // route-specific parser mounted below ever runs.
  const defaultJsonParser = express.json({ limit: '2mb' });
  app.use((request, response, next) => {
    // Both routes below get their own, larger JSON body parser further down (sized for
    // base64-encoded document uploads), so they must be excluded here — otherwise this
    // default 2mb parser would already consume/reject the request body first.
    if (request.path === '/api/agent/documents' || request.path === '/mcp') {
      next();
      return;
    }
    defaultJsonParser(request, response, next);
  });

  app.get('/healthz', (_request, response) => {
    response.json({ status: 'ok' });
  });

  app.get('/readyz', async (_request, response) => {
    const [blob, scriptGeneratorReadiness, speech] = await Promise.all([
      blobStore.checkReadiness(),
      scriptGenerator.checkReadiness(),
      speechSynthesizer.checkReadiness(),
    ]);
    const ok = blob.ok && scriptGeneratorReadiness.ok && speech.ok;
    response.status(ok ? 200 : 503).json({
      status: ok ? 'ready' : 'not_ready',
      dependencies: {
        storage: blob,
        scriptGenerator: scriptGeneratorReadiness,
        speech,
      },
    });
  });

  app.get('/api/voices', (_request, response) => {
    response.json({
      defaultHostVoice: config.defaultHostVoice,
      defaultGuestVoice: config.defaultGuestVoice,
      defaultLocale: DEFAULT_VOICE_LOCALE,
      locales: VOICE_LOCALES,
      voices: VOICE_OPTIONS,
    });
  });

  const documentUploadHandler = async (
    request: express.Request,
    response: express.Response,
    next: express.NextFunction,
  ) => {
    try {
      const requestId = String(request.body.requestId ?? '').trim();
      if (!requestId) {
        throw new AppError(400, 'REQUEST_ID_REQUIRED', '上传请求必须提供 requestId。');
      }

      const existing = await jobStore.getDocumentByRequestId(requestId);
      if (existing) {
        response.json({ document: serializeDocument(existing), reused: true });
        return;
      }

      if (!request.file) {
        throw new AppError(400, 'UPLOAD_FILE_REQUIRED', '请选择一个 PDF 或 PPTX 文件。');
      }

      const result = await processDocumentUpload(dependencies, {
        requestId,
        originalFileName: decodeUploadFileName(request.file.originalname),
        mimeType: request.file.mimetype,
        buffer: request.file.buffer,
      });
      response
        .status(result.reused ? 200 : 201)
        .json({ document: serializeDocument(result.document), reused: result.reused });
    } catch (error) {
      next(error);
    }
  };

  const scriptCreateHandler = createScriptCreateHandler(dependencies);
  const generatedScriptImportHandler = createGeneratedScriptImportHandler(dependencies);
  const scriptUpdateHandler = createScriptUpdateHandler(dependencies);
  const scriptConfirmHandler = createScriptConfirmHandler(dependencies);
  const audioJobCreateHandler = createAudioJobCreateHandler(dependencies);
  const audioJobGetHandler = createAudioJobGetHandler(dependencies);
  const documentAudioJobsListHandler = createDocumentAudioJobsListHandler(dependencies);
  const agentDocumentUploadHandler = createAgentDocumentUploadHandler(dependencies);
  const agentDownloadUrlHandler = createAgentDownloadUrlHandler(dependencies);
  const agentApiKeyGate = requireAgentApiKey(config);

  // Browser web app routes (no per-request auth beyond unguessable IDs — unchanged behavior).
  app.post('/api/documents', upload.single('file'), documentUploadHandler);
  app.post('/api/scripts', scriptCreateHandler);
  app.patch('/api/scripts/:id', scriptUpdateHandler);
  app.post('/api/scripts/:id/confirm', scriptConfirmHandler);
  app.post('/api/audio-jobs', audioJobCreateHandler);
  app.get('/api/audio-jobs/:id', audioJobGetHandler);
  app.get('/api/documents/:id/audio-jobs', documentAudioJobsListHandler);

  // M365 Copilot Studio Agent routes: same business logic, gated by requireAgentApiKey.
  app.post(
    '/api/agent/documents',
    agentApiKeyGate,
    agentDocumentJsonParser,
    agentDocumentUploadHandler,
  );
  app.post('/api/agent/scripts', agentApiKeyGate, scriptCreateHandler);
  app.post('/api/agent/generated-scripts', agentApiKeyGate, generatedScriptImportHandler);
  app.patch('/api/agent/scripts/:id', agentApiKeyGate, scriptUpdateHandler);
  app.post('/api/agent/scripts/:id/confirm', agentApiKeyGate, scriptConfirmHandler);
  app.post('/api/agent/audio-jobs', agentApiKeyGate, audioJobCreateHandler);
  app.get('/api/agent/audio-jobs/:id', agentApiKeyGate, audioJobGetHandler);
  app.get('/api/agent/audio-jobs/:id/download-url', agentApiKeyGate, agentDownloadUrlHandler);

  // MCP (Model Context Protocol) endpoint: lets a Copilot Studio agent's "Add MCP server"
  // tool call the same operations as /api/agent/*, over the MCP Streamable HTTP
  // transport instead of a custom connector. Gated by the same requireAgentApiKey check (the
  // MCP client supplies X-Agent-Api-Key via Copilot Studio's "API key" auth option). Each tool
  // call is dispatched, in-process, to the very same handler instances mounted above — see
  // mcpServer.ts/mcpAdapter.ts — so validation, idempotency, and audit logging never diverge
  // between the REST and MCP entry points.
  const mcpToolHandlers = {
    agentDocumentUploadHandler,
    generatedScriptImportHandler,
    scriptCreateHandler,
    scriptUpdateHandler,
    scriptConfirmHandler,
    audioJobCreateHandler,
    audioJobGetHandler,
    agentDownloadUrlHandler,
  };

  app.post('/mcp', agentApiKeyGate, agentDocumentJsonParser, async (request, response) => {
    let mcpServerInstance: ReturnType<typeof buildMcpServer> | undefined;
    let transport: StreamableHTTPServerTransport | undefined;
    try {
      mcpServerInstance = buildMcpServer(mcpToolHandlers);
      transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcpServerInstance.connect(transport);
      response.on('close', () => {
        transport?.close();
        mcpServerInstance?.close();
      });
      await transport.handleRequest(request, response, request.body);
    } catch (error) {
      logger.error({ error: toErrorMessage(error) }, 'mcp_request_failed');
      if (!response.headersSent) {
        response.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  });

  // Stateless Streamable HTTP servers don't support GET (server-initiated SSE stream) or
  // DELETE (explicit session termination) since there is no session to attach to or tear down.
  app.get('/mcp', agentApiKeyGate, (_request, response) => {
    response.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });
  });
  app.delete('/mcp', agentApiKeyGate, (_request, response) => {
    response.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });
  });

  app.get('/api/audio-jobs/:id/download', async (request, response, next) => {
    try {
      const audioJob = await jobStore.getAudioJob(request.params.id);
      if (!audioJob) {
        throw new AppError(404, 'AUDIO_JOB_NOT_FOUND', '找不到对应音频任务。');
      }
      if (audioJob.status !== 'audio_ready' || !audioJob.audio) {
        throw new AppError(409, 'AUDIO_NOT_READY', '音频尚未生成完成。');
      }

      logger.info(
        {
          event: 'download_issued',
          audioJobId: audioJob.id,
          documentId: audioJob.documentId,
        },
        'download_issued',
      );

      const signedUrl = await blobStore.getDownloadUrl(audioJob.audio, audioJob.downloadFileName);
      if (signedUrl) {
        response.redirect(signedUrl);
        return;
      }

      const buffer = await blobStore.readBuffer(audioJob.audio);
      response.setHeader('Content-Type', audioJob.audio.contentType);
      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${audioJob.downloadFileName}"`,
      );
      response.send(buffer);
    } catch (error) {
      next(error);
    }
  });

  const staticDir = resolveStaticDir();
  if (staticDir) {
    app.use(express.static(staticDir));
    app.get('*', (request, response, next) => {
      if (request.path.startsWith('/api/') || request.path === '/healthz' || request.path === '/readyz') {
        next();
        return;
      }
      response.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  app.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction,
    ) => {
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        response.status(413).json({
          error: {
            code: 'UPLOAD_TOO_LARGE',
            message: `文件大小不能超过 ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB。`,
          },
        });
        return;
      }

      if (isAppError(error)) {
        response.status(error.statusCode).json({
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
          },
        });
        return;
      }

      if (error instanceof ZodError) {
        response.status(400).json({
          error: {
            code: 'REQUEST_VALIDATION_FAILED',
            message: '请求参数校验失败。',
            details: error.issues,
          },
        });
        return;
      }

      logger.error({ error: toErrorMessage(error) }, 'unhandled_error');
      response.status(500).json({
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: '服务器发生未知错误，请稍后再试。',
        },
      });
    },
  );

  return app;
}

export function createTestDependencies(): AppDependencies {
  const defaults = buildDefaultDependencies();
  return {
    ...defaults,
    jobStore: new InMemoryJobStore(),
    scriptGenerator: new MockScriptGenerator(),
    speechSynthesizer: new MockSpeechSynthesizer(),
    blobStore: new LocalDiskBlobStore(path.join(process.cwd(), '.data', 'test-blobs')),
  };
}
