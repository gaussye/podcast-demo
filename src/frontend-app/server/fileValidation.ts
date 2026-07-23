import path from 'node:path';
import * as FileType from 'file-type';
import { AppError } from './errors';
import { UploadFileType } from './types';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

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
