import { buildInternalBlobName, decodeUploadFileName, validateUploadedFile } from '../server/fileValidation';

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

describe('decodeUploadFileName', () => {
  it('leaves ASCII-only names untouched', () => {
    expect(decodeUploadFileName('quarterly-report.pdf')).toBe('quarterly-report.pdf');
  });

  it('repairs mojibake caused by multer/busboy decoding a UTF-8 filename as latin1', () => {
    const original = '内部培训-播客脚本.pdf';
    // Simulate what busboy hands back to multer: the UTF-8 bytes of `original`, each byte
    // reinterpreted as one latin1 code point (exactly the mismatch this function must undo).
    const mojibake = Buffer.from(original, 'utf8').toString('latin1');
    expect(decodeUploadFileName(mojibake)).toBe(original);
  });

  it('falls back to the original string when latin1->utf8 re-decoding is not valid UTF-8', () => {
    // A raw latin1 byte sequence that is not valid UTF-8 (0xE9 alone is an incomplete UTF-8
    // lead byte), so re-decoding must fail closed and return the input unchanged.
    const rawLatin1 = Buffer.from([0xe9, 0x41]).toString('latin1');
    expect(decodeUploadFileName(rawLatin1)).toBe(rawLatin1);
  });
});
