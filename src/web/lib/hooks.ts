import { useCallback, useEffect, useRef, useState } from 'react';

/** Current Unix time in seconds, updated while something on screen counts down. */
export function useNow(everyMs = 1_000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** Sets the title of the browser tab. */
export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title === 'Qalyp Proof' ? title : `${title} · Qalyp Proof`;
  }, [title]);
}

/** Copies text and reports for two seconds that it worked. */
export function useCopy(): [copied: boolean, copy: (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback((text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2_000);
    });
  }, []);
  return [copied, copy];
}

export type Task<T> = {
  running: boolean;
  problem: string | null;
  run: (work: () => Promise<T>) => Promise<T | undefined>;
  clear: () => void;
};

/** Runs one action at a time and keeps its error message for the form. */
export function useTask<T = void>(): Task<T> {
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = useRef(false);
  const run = useCallback(async (work: () => Promise<T>) => {
    if (busy.current) return undefined;
    busy.current = true;
    setRunning(true);
    setProblem(null);
    try {
      return await work();
    } catch (error) {
      setProblem(messageOf(error));
      return undefined;
    } finally {
      busy.current = false;
      setRunning(false);
    }
  }, []);
  const clear = useCallback(() => setProblem(null), []);
  return { running, problem, run, clear };
}

export function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) {
    const isExpected = ['ApiError', 'FileProblem'].includes(error.name);
    if (isExpected) return error.message;
    if (error.name === 'QuotaExceededError')
      return 'This browser cannot store more data. Free some space and try again.';
  }
  return 'Something went wrong in this browser. Reload the page and try again.';
}

/** Saves bytes as a file. The type is always generic, so a browser never runs what it contains. */
export function saveFile(
  name: string,
  content: Uint8Array<ArrayBuffer> | string,
  type = 'application/octet-stream',
): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const fileSlug = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'round';
