import { InMemoryJobStore } from '../server/jobStore';

describe('job store idempotency', () => {
  it('reuses the same document for the same request key', async () => {
    const store = new InMemoryJobStore();
    const draft = {
      id: 'doc_1',
      requestId: 'upload-1',
      status: 'uploaded' as const,
      originalFileName: 'sample.pdf',
      fileType: 'pdf' as const,
      sizeBytes: 123,
      extractedText: 'demo',
      previewText: 'demo',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const first = await store.createDocumentIfAbsent('upload-1', draft);
    const second = await store.createDocumentIfAbsent('upload-1', {
      ...draft,
      id: 'doc_2',
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.record.id).toBe('doc_1');
  });
});
