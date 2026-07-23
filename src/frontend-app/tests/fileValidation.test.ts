import { buildInternalBlobName, validateUploadedFile } from '../server/fileValidation';

describe('file validation', () => {
  it('accepts a real pdf buffer', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    await expect(validateUploadedFile('deck.pdf', 'application/pdf', pdfBuffer)).resolves.toBe(
      'pdf',
    );
  });

  it('rejects a renamed text file', async () => {
    const textBuffer = Buffer.from('not really a pdf');
    await expect(validateUploadedFile('deck.pdf', 'application/pdf', textBuffer)).rejects.toThrow(
      /仅支持真实的 PDF 或 PPTX 文件/,
    );
  });

  it('builds sanitized blob names from internal ids only', () => {
    expect(buildInternalBlobName('doc_123', 'pptx')).toBe('doc_123.pptx');
  });
});
