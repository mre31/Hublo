import { useSyncExternalStore } from 'react';

// One shared timer that fires on minute boundaries: the UI only shows HH:mm,
// so ticking every second just re-renders for nothing.
let now = new Date();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

function schedule() {
  const ms = 60_000 - (Date.now() % 60_000) + 50;
  timer = setTimeout(() => {
    now = new Date();
    listeners.forEach((l) => l());
    schedule();
  }, ms);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    now = new Date();
    schedule();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

const getSnapshot = () => now;

export function useMinuteClock(): Date {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
