import { useEffect, useRef } from 'react';

let last: Element | null = null;
document.addEventListener('focusin', (event) => {
  last = event.target as Element;
});

/**
 * For an element that replaces the control which was just used. Such a control takes the keyboard
 * focus with it when it disappears, so the new element takes the focus over.
 */
export function useTakeOverFocus<T extends HTMLElement>() {
  const element = useRef<T>(null);
  useEffect(() => {
    if (document.activeElement !== document.body || !last || last.isConnected) return;
    last = null;
    element.current?.focus();
  }, []);
  return element;
}
