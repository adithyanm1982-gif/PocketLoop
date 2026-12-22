'use client';
import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

export interface FocusTrapOptions {
  initialFocusRef?: RefObject<HTMLElement | null>;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  onEscape?: () => void;
}

/* Active traps, oldest first. Only the newest one reacts to keys, so stacked drawers do not fight. */
const stack: symbol[] = [];

function focusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if (el.tabIndex < 0 || el.matches(':disabled, input[type="hidden"]')) return false;
    for (let n: HTMLElement | null = el; n && n !== container; n = n.parentElement) {
      if (n.hidden || n.hasAttribute('disabled') && n.tagName !== 'FIELDSET' || n.hasAttribute('inert') || n.getAttribute('aria-hidden') === 'true') return false;
    }
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    // offsetParent is also null for position:fixed elements, which are still focusable
    return el.offsetParent !== null || style.position === 'fixed';
  });
}

/** Keeps Tab focus inside containerRef while active, then returns focus on deactivation or unmount. */
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>, active: boolean, options: FocusTrapOptions = {}): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!active || typeof window === 'undefined' || typeof document === 'undefined') return;
    const container = containerRef.current;
    if (!container) return;

    const id = Symbol('focus-trap');
    stack.push(id);
    const saved = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let addedTabIndex = false;
    const focusContainer = () => {
      if (!container.hasAttribute('tabindex')) {
        container.setAttribute('tabindex', '-1');
        addedTabIndex = true;
      }
      container.focus();
    };

    const initial = optionsRef.current.initialFocusRef?.current ?? focusable(container)[0];
    if (initial) initial.focus();
    else focusContainer();

    const onKeyDown = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id) return;
      if (e.key === 'Escape') {
        optionsRef.current.onEscape?.();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusable(container);
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) {
        e.preventDefault();
        focusContainer();
        return;
      }
      const current = document.activeElement;
      // covers focus that fell to <body> (e.g. the focused button became disabled)
      const outside = !current || current === container || !container.contains(current);
      if (e.shiftKey && (outside || current === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (outside || current === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      stack.splice(stack.indexOf(id), 1);
      if (addedTabIndex) container.removeAttribute('tabindex');
      const target = optionsRef.current.restoreFocusRef?.current ?? saved;
      if (target && target.isConnected) target.focus();
    };
  }, [active, containerRef]);
}