import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { hasText, textOf } from '../../src/client/document-text.ts';
import { readFile } from '../../src/client/files.ts';
import { textFile } from '../support/test-server.ts';

it('reads the text of a PDF on this device, and leaves the file as it is', async () => {
  const path = 'demo/documents/original/requirements.pdf';
  const bytes = new Uint8Array(readFileSync(path));
  const file = await readFile({ name: 'Requirements.PDF', arrayBuffer: async () => bytes.slice().buffer });
  expect(hasText(file)).toBe(true);
  expect(await textOf(file)).toContain('Security review and maintenance of the libfarthing payments library');
  expect(file.bytes).toEqual(bytes);
});

it('says what to do when a document has no readable text', async () => {
  await expect(textOf(await textFile('broken.pdf', 'This is not a PDF'))).rejects.toThrow('paste the text');
  await expect(textOf(await textFile('empty.txt', '  '))).rejects.toThrow('Paste the text');
  expect(hasText(await textFile('photo.png', 'x'))).toBe(false);
});
