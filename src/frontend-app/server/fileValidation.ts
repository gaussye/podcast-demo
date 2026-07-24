import path from 'node:path';
import * as FileType from 'file-type';
import { AppError } from './errors';
import { UploadFileType } from './types';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

// multer/busboy decode the multipart `filename="..."` header as latin1 by default (the historic,
// pre-HTML5 multipart/form-data convention), but every modern browser actually writes that
// filename as raw UTF-8 bytes. For any non-ASCII file name (e.g. Chinese/Cantonese) this mismatch
// produces mojibake (each UTF-8 byte gets reinterpreted as one latin1 code point). Re-decoding the
// bytes as latin1 -> utf8 undoes that mismatch. ASCII-only names are byte-identical in both
// encodings, so this is a no-op for them. We only trust the re-decoded result when it doesn't
// contain the unicode replacement character (meaning the byte sequence was valid UTF-8 all along);
// otherwise we fall back to the original string so we never turn a working name into garbage.
export function decodeUploadFileName(rawName: string): string {
  const redecoded = Buffer.from(rawName, 'latin1').toString('utf8');
  return redecoded.includes('\uFFFD') ? rawName : redecoded;
}

const PDF_MIME_TYPES = new Set(['application/pdf']);
const PPTX_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
]);

function hasPdfSignature(buffer: Buffer): boolean {
  return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

function hasZipSignature(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

export async function validateUploadedFile(
  originalName: string,
  mimeType: string,
  buffer: Buffer,
): Promise<UploadFileType> {
  if (!buffer.length) {
    throw new AppError(400, 'UPLOAD_EMPTY', '上传文件不能为空。');
  }

  const extension = path.extname(originalName).toLowerCase();
  const detectedType = await FileType.fromBuffer(buffer);

  if (extension === '.pdf') {
    if (!hasPdfSignature(buffer) || !PDF_MIME_TYPES.has(detectedType?.mime ?? mimeType)) {
      throw new AppError(
        400,
        'UPLOAD_TYPE_INVALID',
        '仅支持真实的 PDF 或 PPTX 文件，请检查上传内容。',
      );
    }

    return 'pdf';
  }

  if (extension === '.pptx') {
    const detectedMime = detectedType?.mime ?? mimeType;
    if (!hasZipSignature(buffer) || !PPTX_MIME_TYPES.has(detectedMime)) {
      throw new AppError(
        400,
        'UPLOAD_TYPE_INVALID',
        '仅支持真实的 PDF 或 PPTX 文件，请检查上传内容。',
      );
    }

    return 'pptx';
  }

  throw new AppError(400, 'UPLOAD_EXTENSION_INVALID', '只允许上传 .pdf 或 .pptx 文件。');
}

export function buildInternalBlobName(documentId: string, fileType: UploadFileType): string {
  return `${documentId}.${fileType}`;
}
