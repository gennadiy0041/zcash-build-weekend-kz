import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { readFile } from '../../client/files.ts';
import type { LocalFile } from '../../client/files.ts';
import { toBase64url } from '../../protocol/bytes.ts';
import { fileSize } from '../lib/format.ts';
import { messageOf } from '../lib/hooks.ts';
import { Mark } from './basics.tsx';
import { Seal } from './seal.tsx';

export function Field({
  label,
  hint,
  problem,
  children,
}: {
  label: string;
  hint?: ReactNode;
  problem?: string | null;
  children: (ids: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': boolean | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const described = [hint ? `${id}-hint` : '', problem ? `${id}-problem` : ''].filter(Boolean).join(' ');
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <div className="field__hint" id={`${id}-hint`}>
          {hint}
        </div>
      )}
      {children({ id, 'aria-describedby': described || undefined, 'aria-invalid': problem ? true : undefined })}
      {problem && (
        <div className="field__problem" id={`${id}-problem`} role="alert">
          <Mark status="fail" />
          {problem}
        </div>
      )}
    </div>
  );
}

export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="segments">
      <legend className="visually-hidden">{label}</legend>
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function Option({
  name,
  checked,
  disabled,
  onSelect,
  title,
  children,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <label className="option">
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onSelect} />
      <strong>{title}</strong>
      <span>{children}</span>
    </label>
  );
}

/** Reads files on this device. Nothing is uploaded by choosing a file. */
export function FileDrop({
  title,
  hint,
  multiple = true,
  accept,
  onFiles,
}: {
  title: string;
  hint: string;
  multiple?: boolean;
  accept?: string;
  onFiles: (files: LocalFile[]) => void;
}) {
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const take = async (list: FileList | null) => {
    const files = [...(list ?? [])].slice(0, multiple ? undefined : 1);
    if (files.length === 0) return;
    try {
      setProblem(null);
      onFiles(await Promise.all(files.map(readFile)));
    } catch (error) {
      setProblem(error instanceof DOMException ? 'This file cannot be read. Choose it again.' : messageOf(error));
    }
  };
  return (
    <div>
      <div
        className={`drop ${over ? 'drop--over' : ''}`}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          void take(event.dataTransfer.files);
        }}
      >
        <strong>
          {title} <u>Browse</u>
        </strong>
        <span>{hint}</span>
        <input
          type="file"
          aria-label={`${title} ${hint}`}
          multiple={multiple}
          accept={accept}
          onChange={(event) => {
            void take(event.target.files);
            // Choosing the same file again must work too.
            event.target.value = '';
          }}
        />
      </div>
      {problem && (
        <p className="field__problem" role="alert">
          <Mark status="fail" />
          {problem}
        </p>
      )}
    </div>
  );
}

const hexToSeal = (hex: string): string =>
  toBase64url(Uint8Array.from(hex.match(/.{2}/g)!, (pair) => Number.parseInt(pair, 16)));

/** The fingerprint of a file as a small seal. */
export const FingerprintSeal = ({ sha256 }: { sha256: string }) => <Seal value={hexToSeal(sha256)} />;

export function FileList({
  files,
  onRemove,
  action,
}: {
  files: readonly LocalFile[];
  onRemove?: (file: LocalFile) => void;
  action?: (file: LocalFile) => ReactNode;
}) {
  return (
    <ul className="file-list">
      {files.map((file) => (
        <li key={`${file.entry.name}/${file.entry.sha256}`}>
          <FingerprintSeal sha256={file.entry.sha256} />
          <div>
            <b>{file.entry.name}</b>
            <small>{fileSize(file.entry.size)}</small>
          </div>
          {onRemove && (
            <button type="button" className="link-button" onClick={() => onRemove(file)}>
              Remove<span className="visually-hidden"> {file.entry.name}</span>
            </button>
          )}
          {action?.(file)}
        </li>
      ))}
    </ul>
  );
}

/** A native modal dialog: focus stays inside and Escape closes it. */
export function Dialog({
  title,
  open,
  onClose,
  children,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!open) return dialog.close();
    if (!dialog.open) dialog.showModal();
    // The first field, or the heading when a new step has nothing to fill in. Otherwise the browser
    // would choose the close button, and the first space in a name would close the dialog.
    (dialog.querySelector<HTMLElement>('[data-autofocus]') ?? dialog.querySelector('h2'))?.focus();
  }, [open, title]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={id}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      {open && (
        <>
          <div className="dialog__head">
            <h2 id={id} tabIndex={-1}>
              {title}
            </h2>
            <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </button>
          </div>
          <div className="dialog__body">{children}</div>
        </>
      )}
    </dialog>
  );
}
