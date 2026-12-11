import React, { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { subscribeContainerLogs } from '../../api/client';
import { DialogFrame } from '../../components/ui/WindowFrame';
import { useI18n } from '../../i18n';

export const ContainerLogsDrawer: React.FC<{
  containerId: string;
  containerName: string;
  onClose: () => void;
}> = ({ containerId, containerName, onClose }) => {
  const { t } = useI18n();
  const [lines, setLines] = useState<string[]>([]);
  const [connected, setConnected] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    setLines([]);
    // A chatty container can send hundreds of lines a second: collect them and
    // commit at most once per frame.
    let pending: string[] = [];
    let frame = 0;
    const flush = () => {
      frame = 0;
      const batch = pending;
      pending = [];
      setLines((prev) => {
        const next = prev.concat(batch);
        return next.length > 1000 ? next.slice(-1000) : next;
      });
    };
    const unsub = subscribeContainerLogs(
      containerId,
      (line) => {
        pending.push(line);
        if (!frame) frame = requestAnimationFrame(flush);
      },
      (up) => {
        // A reconnect replays the tail: start over instead of showing it twice.
        if (up) {
          pending = [];
          setLines([]);
        }
        setConnected(up);
      },
    );
    return () => {
      if (frame) cancelAnimationFrame(frame);
      unsub();
    };
  }, [containerId]);

  useEffect(() => {
    if (autoScroll && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [lines, autoScroll]);

  return (
    <DialogFrame
      onClose={onClose}
      maxWidthClass="max-w-[900px]"
      zIndexClass="z-[65]"
      ariaLabel={`${containerName} logs`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-[var(--border)]">
        <div className="flex items-center gap-3">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              connected ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]' : 'bg-white/30'
            }`}
          />
          <div>
            <h3 className="text-[1rem] font-semibold text-white">{containerName}</h3>
            <p className="text-[0.75rem] text-[var(--text-2)]">
              {connected ? t('apps.logsConnected') : t('apps.logsDisconnected')}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 rounded-full bg-[var(--surface-2)] px-3 py-1.5 text-[0.78125rem] text-white/85 cursor-pointer">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            {t('apps.autoScroll')}
          </label>
          <button
            type="button"
            onClick={() => setLines([])}
            className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3 py-1.5 text-[0.78125rem] text-white/85 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t('terminal.clear')}
          </button>
        </div>
      </div>

      <pre
        ref={preRef}
        className="h-[58dvh] overflow-auto bg-[#07080b] p-4 text-[0.78125rem] leading-relaxed text-emerald-100/85 whitespace-pre-wrap break-all"
        style={{ fontFamily: 'var(--font-mono)' }}
      >
        {lines.length === 0 ? (
          <span className="text-white/35">{t('common.loading')}</span>
        ) : (
          lines.join('\n')
        )}
      </pre>
    </DialogFrame>
  );
};
