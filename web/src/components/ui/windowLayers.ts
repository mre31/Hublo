import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

// Windows and dialogs stack, and Escape closes only the topmost one. With one listener each,
// the window underneath registered first and closed together with any dialog opened over it.
const escapeLayers: { current: () => void }[] = [];

function onEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const top = escapeLayers[escapeLayers.length - 1];
  if (!top) return;
  e.preventDefault();
  top.current();
}

export function useEscapeLayer(onClose: () => void, enabled = true) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!enabled) return;
    const layer = onCloseRef;
    escapeLayers.push(layer);
    if (escapeLayers.length === 1) window.addEventListener('keydown', onEscape);
    return () => {
      const index = escapeLayers.lastIndexOf(layer);
      if (index !== -1) escapeLayers.splice(index, 1);
      if (escapeLayers.length === 0) window.removeEventListener('keydown', onEscape);
    };
  }, [enabled]);
}

type Frame = { element: HTMLElement; modal: boolean };
const frames: Frame[] = [];
const subscribers = new Set<() => void>();
// An auto-focused input may already own focus when its frame registers.
const focusHistory: HTMLElement[] = [];

document.addEventListener('focusin', (event) => {
  if (!(event.target instanceof HTMLElement)) return;
  focusHistory.unshift(event.target);
  if (focusHistory.length > 12) focusHistory.pop();
});

function subscribe(callback: () => void) {
  subscribers.add(callback);
  return () => { subscribers.delete(callback); };
}

function modalOpen() {
  return frames.some((frame) => frame.modal);
}

export function useModalOpen() {
  return useSyncExternalStore(subscribe, modalOpen);
}

function syncFrames() {
  const top = [...frames].reverse().find((frame) => frame.modal);
  for (const frame of frames) frame.element.inert = !!top && frame !== top;
  subscribers.forEach((callback) => callback());
}

export function useFrameFocus(present: boolean, modal = true) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !present) return;
    const opener = focusHistory.find((target) => target.isConnected && !element.contains(target));
    const frame = { element, modal };
    frames.push(frame);
    syncFrames();

    const focus = requestAnimationFrame(() => {
      if (!element.inert && !element.contains(document.activeElement)) {
        element.focus({ preventScroll: true });
      }
    });

    const onTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented) return;
      const controls = [...element.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]',
      )].filter((control) => control.tabIndex >= 0 && !control.matches(':disabled') &&
        !control.closest('[inert]') && control.getClientRects().length > 0 &&
        getComputedStyle(control).visibility === 'visible');
      const first = controls[0];
      const last = controls.at(-1);
      if (!first || (event.shiftKey
        ? document.activeElement === first || document.activeElement === element
        : document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last ?? element : first ?? element).focus({ preventScroll: true });
      }
    };
    if (modal) element.addEventListener('keydown', onTab);

    return () => {
      cancelAnimationFrame(focus);
      element.removeEventListener('keydown', onTab);
      frames.splice(frames.indexOf(frame), 1);
      syncFrames();
      requestAnimationFrame(() => {
        if (frames.some((current) => current.element === element)) return;
        const active = document.activeElement;
        if (active !== document.body && !element.contains(active)) return;
        const target = opener?.isConnected && !opener.closest('[inert]') ? opener : frames.at(-1)?.element;
        target?.focus({ preventScroll: true });
      });
    };
  }, [present, modal]);
  return ref;
}
