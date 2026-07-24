import { z } from 'zod';

export const scriptTurnSchema = z
  .object({
    speaker: z.enum(['host', 'guest']),
    text: z.string().trim().min(1).max(6_000),
  })
  .strict();

export const podcastScriptSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    hostVoiceHint: z.string().trim().min(1).max(100).optional(),
    guestVoiceHint: z.string().trim().min(1).max(100).optional(),
    turns: z.array(scriptTurnSchema).min(2).max(40),
  })
  .strict();

export const createScriptRequestSchema = z
  .object({
    documentId: z.string().trim().min(1),
    participantCount: z.number().int().min(2).max(2),
    targetDurationMinutes: z.number().int().min(1).max(60),
    style: z.string().trim().min(1).max(200),
    requestId: z.string().trim().min(1).max(200),
  })
  .strict();

export const updateScriptRequestSchema = z
  .object({
    requestId: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(200).optional(),
    turns: z.array(scriptTurnSchema).min(2).max(40).optional(),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.turns !== undefined, {
    message: '必须至少提供 title 或 turns。',
    path: ['title'],
  });

export const confirmScriptRequestSchema = z
  .object({
    requestId: z.string().trim().min(1).max(200),
  })
  .strict();

export const createAudioJobRequestSchema = z
  .object({
    documentId: z.string().trim().min(1),
    scriptId: z.string().trim().min(1),
    hostVoice: z.string().trim().min(1).max(100),
    guestVoice: z.string().trim().min(1).max(100),
    requestId: z.string().trim().min(1).max(200),
  })
  .strict();

// Used only by the M365 Copilot Studio Agent's custom connector (POST /api/agent/documents).
// Copilot Studio topics fetch the Teams attachment bytes and base64-encode them via an
// expression before calling the connector, since multipart/form-data support in the
// custom connector wizard is historically less reliable than a plain JSON+base64 body.
export const agentUploadDocumentRequestSchema = z
  .object({
    requestId: z.string().trim().min(1).max(200),
    fileName: z.string().trim().min(1).max(260),
    contentBase64: z.string().trim().min(1),
  })
  .strict();
