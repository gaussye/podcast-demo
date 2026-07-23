import fs from 'node:fs/promises';
import path from 'node:path';
import { extractTextFromPdf, extractTextFromPptx } from '../server/textExtraction';

const fixturesDir = path.join(process.cwd(), 'tests', 'fixtures');

describe('document extraction', () => {
  it('extracts text from the sample pdf fixture', async () => {
    const buffer = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));
    const text = await extractTextFromPdf(buffer);
    expect(text).toContain('Podcast Test PDF');
  });

  it('extracts text from the sample pptx fixture', async () => {
    const buffer = await fs.readFile(path.join(fixturesDir, 'sample.pptx'));
    const text = await extractTextFromPptx(buffer);
    expect(text).toContain('播客测试 PPTX');
  });
});
