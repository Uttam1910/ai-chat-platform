import { describe, expect, it } from 'vitest';
import { chunkText, detectFileType, estimateTokens, extractText } from '../../src/modules/files/extraction.service.js';
import { cosineSimilarity, decodeEmbedding, encodeEmbedding } from '../../src/modules/files/retrieval.service.js';
import { buildSystemPrompt } from '../../src/ai/prompts/index.js';

describe('content sniffing', () => {
  it('accepts genuine text regardless of the declared type', async () => {
    const detected = await detectFileType(Buffer.from('# Notes\n\nplain text'), 'text/markdown', 'a.md');
    expect(detected.mimeType).toBe('text/markdown');
    expect(detected.spec.extractable).toBe(true);
  });

  it('classifies by the actual bytes, not the declared type', async () => {
    // A real 1x1 PNG, uploaded as text/plain with a .txt name.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const detected = await detectFileType(png, 'text/plain', 'fake.txt');

    expect(detected.mimeType).toBe('image/png');
    expect(detected.spec.kind).toBe('IMAGE');
  });

  it('rejects a truncated binary file instead of crashing', async () => {
    // A PNG signature followed by a chunk header the parser cannot finish.
    // The sniffer throws on this; it must surface as a clean rejection.
    const truncated = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    await expect(detectFileType(truncated, 'text/plain', 'truncated.txt')).rejects.toThrow(
      /not a supported file type/i,
    );
  });

  it('rejects a type that is not on the allow-list', async () => {
    const executable = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
    await expect(detectFileType(executable, 'text/plain', 'x.txt')).rejects.toThrow(/not supported/i);
  });

  it('rejects content with embedded NUL bytes', async () => {
    const binary = Buffer.concat([Buffer.from('text'), Buffer.from([0x00]), Buffer.from('more')]);
    await expect(detectFileType(binary, 'text/plain', 'x.txt')).rejects.toThrow();
  });

  it('falls back to plain text for malformed JSON', async () => {
    const detected = await detectFileType(Buffer.from('{not valid json'), 'application/json', 'a.json');
    expect(detected.mimeType).toBe('text/plain');
  });
});

describe('text extraction', () => {
  it('reads plain text formats verbatim', async () => {
    const result = await extractText(Buffer.from('  hello world  '), 'text/plain');
    expect(result.text).toBe('hello world');
    expect(result.pageCount).toBeNull();
  });

  it('returns empty text for a format it cannot read', async () => {
    const result = await extractText(Buffer.from('binary'), 'image/png');
    expect(result.text).toBe('');
  });
});

describe('chunking', () => {
  it('keeps a short document as one chunk', () => {
    const chunks = chunkText('A short note.');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toBe('A short note.');
  });

  it('returns nothing for empty input', () => {
    expect(chunkText('')).toHaveLength(0);
    expect(chunkText('   \n\n  ')).toHaveLength(0);
  });

  it('splits a long document on paragraph boundaries', () => {
    const paragraph = 'Sentence about indexes and query planning. '.repeat(20);
    const document = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}. ${paragraph}`).join('\n\n');

    const chunks = chunkText(document);
    expect(chunks.length).toBeGreaterThan(1);
    // No chunk should be wildly oversized.
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThan(5000);
    // Every chunk carries an estimate for budgeting.
    for (const chunk of chunks) expect(chunk.tokenEstimate).toBeGreaterThan(0);
  });

  it('hard-splits a single paragraph that exceeds the target size', () => {
    const chunks = chunkText('x'.repeat(12_000));
    expect(chunks.length).toBeGreaterThan(2);
  });

  it('preserves all the source text across chunks', () => {
    const document = Array.from({ length: 8 }, (_, i) => `Unique marker ${i} in this paragraph.`).join('\n\n');
    const combined = chunkText(document).map((chunk) => chunk.content).join(' ');
    for (let i = 0; i < 8; i += 1) expect(combined).toContain(`Unique marker ${i}`);
  });

  it('estimates tokens proportionally to length', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('x'.repeat(400))).toBe(100);
    expect(estimateTokens('x'.repeat(800))).toBeGreaterThan(estimateTokens('x'.repeat(400)));
  });
});

describe('embedding storage', () => {
  it('round-trips a vector through the byte encoding', () => {
    const vector = [0.5, -0.25, 0, 1, -1, 0.123_456];
    const decoded = decodeEmbedding(encodeEmbedding(vector));

    expect(decoded).toHaveLength(vector.length);
    for (let i = 0; i < vector.length; i += 1) {
      expect(decoded[i]).toBeCloseTo(vector[i], 5);
    }
  });

  it('scores identical vectors at 1 and opposites at -1', () => {
    const a = Float32Array.from([1, 2, 3]);
    const b = Float32Array.from([1, 2, 3]);
    const opposite = Float32Array.from([-1, -2, -3]);
    const orthogonal = Float32Array.from([-2, 1, 0]);

    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 6);
    expect(cosineSimilarity(a, opposite)).toBeCloseTo(-1, 6);
    expect(cosineSimilarity(Float32Array.from([1, 0, 0]), Float32Array.from([0, 1, 0]))).toBeCloseTo(0, 6);
    expect(cosineSimilarity(a, orthogonal)).toBeLessThan(1);
  });

  it('returns zero rather than throwing on mismatched or empty vectors', () => {
    expect(cosineSimilarity(Float32Array.from([1, 2]), Float32Array.from([1, 2, 3]))).toBe(0);
    expect(cosineSimilarity(Float32Array.from([0, 0]), Float32Array.from([0, 0]))).toBe(0);
  });
});

describe('prompt assembly', () => {
  it('layers project, user and conversation instructions in order', () => {
    const prompt = buildSystemPrompt({
      projectPrompt: 'PROJECT_RULE',
      userPrompt: 'USER_RULE',
      conversationPrompt: 'CONVERSATION_RULE',
    });

    expect(prompt.indexOf('PROJECT_RULE')).toBeLessThan(prompt.indexOf('USER_RULE'));
    expect(prompt.indexOf('USER_RULE')).toBeLessThan(prompt.indexOf('CONVERSATION_RULE'));
  });

  it('omits empty sections', () => {
    const prompt = buildSystemPrompt({ projectPrompt: '  ', userPrompt: null });
    expect(prompt).not.toContain('Project instructions');
    expect(prompt).not.toContain('User instructions');
  });

  it('places retrieved context last, so the cached prefix stays stable', () => {
    const prompt = buildSystemPrompt({
      userPrompt: 'USER_RULE',
      retrievedContext: [{ source: 'runbook.md', content: 'PASSAGE_TEXT' }],
    });

    expect(prompt).toContain('PASSAGE_TEXT');
    expect(prompt).toContain('[1] runbook.md');
    expect(prompt.indexOf('USER_RULE')).toBeLessThan(prompt.indexOf('PASSAGE_TEXT'));
  });

  it('tells the model not to invent an answer from missing context', () => {
    const prompt = buildSystemPrompt({
      retrievedContext: [{ source: 'a.md', content: 'x' }],
    });
    expect(prompt).toMatch(/say so rather than inventing/i);
  });
});
