import JSZip from 'jszip';
import pdfParse from 'pdf-parse';
import { parseStringPromise } from 'xml2js';
import { AppError } from './errors';
import { UploadFileType } from './types';

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function extractPdfLiteralStrings(buffer: Buffer): string {
  const source = buffer.toString('latin1');
  const matches = [...source.matchAll(/\(([^()]*)\)\s*Tj/g)];
  const text = matches
    .map((match) => match[1].replace(/\\([()\\])/g, '$1'))
    .map((entry) => normalizeWhitespace(entry))
    .filter(Boolean)
    .join(' ');

  return normalizeWhitespace(text);
}

export function buildPreviewText(value: string, maxLength = 280): string {
  const normalized = normalizeWhitespace(value);
  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength)}…`;
}

export async function extractTextFromPdf(buffer: Buffer): Promise<string> {
  try {
    const result = await pdfParse(buffer);
    const text = normalizeWhitespace(result.text ?? '');
    if (text) {
      return text;
    }
  } catch {
    // Fall through to a conservative literal-string fallback for simple PDFs.
  }

  const fallbackText = extractPdfLiteralStrings(buffer);
  if (!fallbackText) {
    throw new AppError(422, 'PDF_TEXT_EMPTY', 'PDF 未提取到可用文本。');
  }

  return fallbackText;
}

function collectTextRuns(node: unknown, values: string[]): void {
  if (!node || typeof node !== 'object') {
    return;
  }

  if (Array.isArray(node)) {
    node.forEach((item) => collectTextRuns(item, values));
    return;
  }

  for (const [key, value] of Object.entries(node)) {
    if (key === 'a:t') {
      const entries = Array.isArray(value) ? value : [value];
      entries
        .map((entry) => (typeof entry === 'string' ? entry : ''))
        .map((entry) => normalizeWhitespace(entry))
        .filter(Boolean)
        .forEach((entry) => values.push(entry));
      continue;
    }

    collectTextRuns(value, values);
  }
}

export async function extractTextFromPptx(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((left, right) => left.localeCompare(right, 'en'));

  if (!slideNames.length) {
    throw new AppError(422, 'PPTX_SLIDES_MISSING', 'PPTX 中未找到可读取的幻灯片文本。');
  }

  const allTexts: string[] = [];
  for (const slideName of slideNames) {
    const xmlContent = await zip.file(slideName)?.async('string');
    if (!xmlContent) {
      continue;
    }

    const parsed = await parseStringPromise(xmlContent);
    collectTextRuns(parsed, allTexts);
  }

  const text = normalizeWhitespace(allTexts.join(' '));
  if (!text) {
    throw new AppError(422, 'PPTX_TEXT_EMPTY', 'PPTX 未提取到可用文本。');
  }

  return text;
}

export async function extractTextFromDocument(
  fileType: UploadFileType,
  buffer: Buffer,
): Promise<string> {
  return fileType === 'pdf' ? extractTextFromPdf(buffer) : extractTextFromPptx(buffer);
}
