import { fromUtf8 } from '../protocol/bytes.ts';
import { FileProblem } from './files.ts';
import type { LocalFile } from './files.ts';

/** File types whose text can be read on this device. */
export const TEXT_TYPES = ['.pdf', '.txt', '.md'] as const;
export const hasText = ({ entry }: LocalFile): boolean =>
  TEXT_TYPES.some((type) => entry.name.toLowerCase().endsWith(type));

/** The text of a document, for the AI review. The PDF library is loaded only when it is needed. */
export async function textOf({ entry, bytes }: LocalFile): Promise<string> {
  let text: string;
  try {
    if (entry.name.toLowerCase().endsWith('.pdf')) {
      const { extractText } = await import('unpdf');
      // The library takes over the memory that it gets.
      text = (await extractText(bytes.slice())).text.join('\n\n');
    } else {
      text = fromUtf8(bytes);
    }
  } catch {
    throw new FileProblem(`The text of ${entry.name} cannot be read. Open the document and paste the text.`);
  }
  if (!text.trim()) throw new FileProblem(`${entry.name} contains pictures, not text. Paste the text instead.`);
  return text.trim();
}
