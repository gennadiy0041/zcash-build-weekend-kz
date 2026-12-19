import { sha256Hex } from '../protocol/bytes.ts';
import { cleanLabel, LIMITS } from '../protocol/manifest.ts';
import type { DocumentEntry } from '../protocol/manifest.ts';

/** A file that was read into memory on this device. */
export type LocalFile = { entry: DocumentEntry; bytes: Uint8Array<ArrayBuffer> };

export async function readFile(file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }): Promise<LocalFile> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { bytes, entry: { name: cleanLabel(file.name), size: bytes.length, sha256: await sha256Hex(bytes) } };
}

/** Adds files to a selection. A file with the same name replaces the earlier one. */
export function mergeFiles(current: readonly LocalFile[], added: readonly LocalFile[]): LocalFile[] {
  const names = new Set(added.map((file) => file.entry.name));
  return [...current.filter((file) => !names.has(file.entry.name)), ...added];
}

/**
 * Gives files with sealed contents the names under which they were sealed, so nobody can choose
 * other names for them after the deadline.
 */
export function withSealedNames(sealed: readonly DocumentEntry[], files: readonly LocalFile[]): LocalFile[] {
  const free = [...files];
  const named = sealed.flatMap((entry): LocalFile[] => {
    const index = free.findIndex((file) => file.entry.sha256 === entry.sha256);
    return index === -1 ? [] : [{ bytes: free.splice(index, 1)[0]!.bytes, entry }];
  });
  return [...named, ...free];
}

export class FileProblem extends Error {
  override name = 'FileProblem';
}

/** Checks a set of files before it is sealed. Throws with a message for the person. */
export function checkFiles(files: readonly LocalFile[]): void {
  if (files.length === 0) throw new FileProblem('Add at least one file.');
  if (files.length > LIMITS.documents) throw new FileProblem(`Add at most ${LIMITS.documents} files.`);
  const names = files.map((file) => file.entry.name);
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated) throw new FileProblem(`Two files are called ${repeated}. Rename one of them.`);
  const tooLong = names.find((name) => name.length > LIMITS.fileName);
  if (tooLong) throw new FileProblem('One of the file names is too long.');
  const empty = files.find((file) => file.entry.size === 0);
  if (empty) throw new FileProblem(`${empty.entry.name} is empty.`);
  const total = files.reduce((sum, file) => sum + file.entry.size, 0);
  if (total > LIMITS.packageBytes) {
    throw new FileProblem(`All files together can have at most ${LIMITS.packageBytes / 1024 / 1024} MB.`);
  }
}
