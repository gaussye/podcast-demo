import fs from 'node:fs';
import path from 'node:path';
import {
  AudioJobRecord,
  DocumentRecord,
  IdempotencyScope,
  ScriptRecord,
} from './types';

interface IdempotencyRecord {
  entityType: 'document' | 'script' | 'audioJob';
  entityId: string;
}

interface StoreState {
  documents: Record<string, DocumentRecord>;
  scripts: Record<string, ScriptRecord>;
  audioJobs: Record<string, AudioJobRecord>;
  idempotency: Record<string, IdempotencyRecord>;
}

const EMPTY_STATE: StoreState = {
  documents: {},
  scripts: {},
  audioJobs: {},
  idempotency: {},
};

function clone<T>(value: T): T {
  if (value === undefined || value === null) {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function idempotencyKey(scope: IdempotencyScope, requestId: string): string {
  return `${scope}:${requestId}`;
}

export interface JobStore {
  createDocumentIfAbsent(
    requestId: string,
    draft: DocumentRecord,
  ): Promise<{ record: DocumentRecord; created: boolean }>;
  createScriptIfAbsent(
    requestId: string,
    draft: ScriptRecord,
  ): Promise<{ record: ScriptRecord; created: boolean }>;
  createAudioJobIfAbsent(
    requestId: string,
    draft: AudioJobRecord,
  ): Promise<{ record: AudioJobRecord; created: boolean }>;
  getDocument(id: string): Promise<DocumentRecord | undefined>;
  getScript(id: string): Promise<ScriptRecord | undefined>;
  getAudioJob(id: string): Promise<AudioJobRecord | undefined>;
  getDocumentByRequestId(requestId: string): Promise<DocumentRecord | undefined>;
  getScriptByRequestId(requestId: string): Promise<ScriptRecord | undefined>;
  getAudioJobByRequestId(requestId: string): Promise<AudioJobRecord | undefined>;
  listAudioJobsByDocument(documentId: string): Promise<AudioJobRecord[]>;
  markMutationHandled(
    scope: Exclude<IdempotencyScope, 'document:create' | 'script:create' | 'audio:create'>,
    requestId: string,
    entityType: 'document' | 'script' | 'audioJob',
    entityId: string,
  ): Promise<void>;
  getMutationTarget(
    scope: Exclude<IdempotencyScope, 'document:create' | 'script:create' | 'audio:create'>,
    requestId: string,
  ): Promise<IdempotencyRecord | undefined>;
  updateDocument(
    id: string,
    updater: (record: DocumentRecord) => DocumentRecord,
  ): Promise<DocumentRecord>;
  updateScript(id: string, updater: (record: ScriptRecord) => ScriptRecord): Promise<ScriptRecord>;
  updateAudioJob(
    id: string,
    updater: (record: AudioJobRecord) => AudioJobRecord,
  ): Promise<AudioJobRecord>;
}

abstract class BaseJobStore implements JobStore {
  private lock: Promise<unknown> = Promise.resolve();

  protected constructor(protected state: StoreState) {}

  protected abstract persistState(state: StoreState): void | Promise<void>;

  private async withLock<T>(callback: () => T | Promise<T>): Promise<T> {
    const next = this.lock.then(callback, callback);
    this.lock = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async mutate<T>(callback: (state: StoreState) => T | Promise<T>): Promise<T> {
    return this.withLock(async () => {
      const result = await callback(this.state);
      await this.persistState(this.state);
      return clone(result);
    });
  }

  async createDocumentIfAbsent(
    requestId: string,
    draft: DocumentRecord,
  ): Promise<{ record: DocumentRecord; created: boolean }> {
    return this.mutate((state) => {
      const existing = state.idempotency[idempotencyKey('document:create', requestId)];
      if (existing) {
        return { record: state.documents[existing.entityId], created: false };
      }

      state.documents[draft.id] = clone(draft);
      state.idempotency[idempotencyKey('document:create', requestId)] = {
        entityType: 'document',
        entityId: draft.id,
      };
      return { record: draft, created: true };
    });
  }

  async createScriptIfAbsent(
    requestId: string,
    draft: ScriptRecord,
  ): Promise<{ record: ScriptRecord; created: boolean }> {
    return this.mutate((state) => {
      const existing = state.idempotency[idempotencyKey('script:create', requestId)];
      if (existing) {
        return { record: state.scripts[existing.entityId], created: false };
      }

      state.scripts[draft.id] = clone(draft);
      state.idempotency[idempotencyKey('script:create', requestId)] = {
        entityType: 'script',
        entityId: draft.id,
      };
      return { record: draft, created: true };
    });
  }

  async createAudioJobIfAbsent(
    requestId: string,
    draft: AudioJobRecord,
  ): Promise<{ record: AudioJobRecord; created: boolean }> {
    return this.mutate((state) => {
      const existing = state.idempotency[idempotencyKey('audio:create', requestId)];
      if (existing) {
        return { record: state.audioJobs[existing.entityId], created: false };
      }

      state.audioJobs[draft.id] = clone(draft);
      state.idempotency[idempotencyKey('audio:create', requestId)] = {
        entityType: 'audioJob',
        entityId: draft.id,
      };
      return { record: draft, created: true };
    });
  }

  async getDocument(id: string): Promise<DocumentRecord | undefined> {
    return clone(this.state.documents[id]);
  }

  async getScript(id: string): Promise<ScriptRecord | undefined> {
    return clone(this.state.scripts[id]);
  }

  async getAudioJob(id: string): Promise<AudioJobRecord | undefined> {
    return clone(this.state.audioJobs[id]);
  }

  async getDocumentByRequestId(requestId: string): Promise<DocumentRecord | undefined> {
    const existing = this.state.idempotency[idempotencyKey('document:create', requestId)];
    return existing ? clone(this.state.documents[existing.entityId]) : undefined;
  }

  async getScriptByRequestId(requestId: string): Promise<ScriptRecord | undefined> {
    const existing = this.state.idempotency[idempotencyKey('script:create', requestId)];
    return existing ? clone(this.state.scripts[existing.entityId]) : undefined;
  }

  async getAudioJobByRequestId(requestId: string): Promise<AudioJobRecord | undefined> {
    const existing = this.state.idempotency[idempotencyKey('audio:create', requestId)];
    return existing ? clone(this.state.audioJobs[existing.entityId]) : undefined;
  }

  // Returns every audio job ever created for a document, newest first, so the UI can show a
  // full generation history rather than only the single most recent job.
  async listAudioJobsByDocument(documentId: string): Promise<AudioJobRecord[]> {
    return Object.values(this.state.audioJobs)
      .filter((job) => job.documentId === documentId)
      .map((job) => clone(job))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async markMutationHandled(
    scope: Exclude<IdempotencyScope, 'document:create' | 'script:create' | 'audio:create'>,
    requestId: string,
    entityType: 'document' | 'script' | 'audioJob',
    entityId: string,
  ): Promise<void> {
    await this.mutate((state) => {
      state.idempotency[idempotencyKey(scope, requestId)] = { entityType, entityId };
    });
  }

  async getMutationTarget(
    scope: Exclude<IdempotencyScope, 'document:create' | 'script:create' | 'audio:create'>,
    requestId: string,
  ): Promise<IdempotencyRecord | undefined> {
    const existing = this.state.idempotency[idempotencyKey(scope, requestId)];
    return existing ? clone(existing) : undefined;
  }

  async updateDocument(
    id: string,
    updater: (record: DocumentRecord) => DocumentRecord,
  ): Promise<DocumentRecord> {
    return this.mutate((state) => {
      state.documents[id] = updater(clone(state.documents[id]));
      return state.documents[id];
    });
  }

  async updateScript(
    id: string,
    updater: (record: ScriptRecord) => ScriptRecord,
  ): Promise<ScriptRecord> {
    return this.mutate((state) => {
      state.scripts[id] = updater(clone(state.scripts[id]));
      return state.scripts[id];
    });
  }

  async updateAudioJob(
    id: string,
    updater: (record: AudioJobRecord) => AudioJobRecord,
  ): Promise<AudioJobRecord> {
    return this.mutate((state) => {
      state.audioJobs[id] = updater(clone(state.audioJobs[id]));
      return state.audioJobs[id];
    });
  }
}

export class InMemoryJobStore extends BaseJobStore {
  constructor(seed: Partial<StoreState> = {}) {
    super({
      documents: seed.documents ?? {},
      scripts: seed.scripts ?? {},
      audioJobs: seed.audioJobs ?? {},
      idempotency: seed.idempotency ?? {},
    });
  }

  protected persistState(): void {}
}

export class FileJobStore extends BaseJobStore {
  // Local/dev default: a durable JSON file guarded by the in-process lock above.
  // Production can replace this implementation with Azure Table Storage through the same interface.
  constructor(private readonly filePath: string) {
    super(loadExistingState(filePath));
  }

  protected persistState(state: StoreState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(state, null, 2), 'utf8');
  }
}

function loadExistingState(filePath: string): StoreState {
  if (!fs.existsSync(filePath)) {
    return clone(EMPTY_STATE);
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) {
    return clone(EMPTY_STATE);
  }

  return {
    ...clone(EMPTY_STATE),
    ...JSON.parse(raw),
  } as StoreState;
}
