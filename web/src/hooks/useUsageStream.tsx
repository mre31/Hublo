import React, { createContext, useContext, useEffect, useState } from 'react';
import { Usage } from '../api/types';
import { subscribeUsageStream } from '../api/client';

export const HISTORY_MS = 5 * 60 * 1000;

export type UsageSample = { at: number; cpu: number; rx: number; tx: number };

const UsageContext = createContext<Usage | null>(null);
const HistoryContext = createContext<UsageSample[]>([]);

export const UsageProvider: React.FC<{ enabled: boolean; children: React.ReactNode }> = ({
  enabled,
  children,
}) => {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [history, setHistory] = useState<UsageSample[]>([]);

  // Only stream while the page is visible: a background tab gets nothing from a
  // frame every two seconds. Hidden for a short while keeps the socket open.
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onChange = () => {
      clearTimeout(timer);
      if (document.hidden) timer = setTimeout(() => setVisible(false), 30_000);
      else setVisible(true);
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onChange);
    };
  }, []);

  useEffect(() => {
    if (!enabled) {
      setUsage(null);
      setHistory([]);
      return;
    }
    if (!visible) return;
    let mounted = true;
    // The server pushes a snapshot as soon as the socket opens, so no separate GET.
    const unsub = subscribeUsageStream((next) => {
      if (!mounted) return;
      setUsage(next);
      // Browser time, so that a server clock that jumps cannot distort the chart.
      const at = Date.now();
      setHistory((prev) => [
        ...prev.filter((s) => at - s.at <= HISTORY_MS),
        { at, cpu: next.cpu.percent, rx: next.network.rxBytesPerSec, tx: next.network.txBytesPerSec },
      ]);
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, [enabled, visible]);

  return (
    <UsageContext.Provider value={usage}>
      <HistoryContext.Provider value={history}>{children}</HistoryContext.Provider>
    </UsageContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export function useLiveUsage(): Usage | null {
  return useContext(UsageContext);
}

/** Samples of the last five minutes, collected since the page was opened. */
// eslint-disable-next-line react-refresh/only-export-components
export function useUsageHistory(): UsageSample[] {
  return useContext(HistoryContext);
}
