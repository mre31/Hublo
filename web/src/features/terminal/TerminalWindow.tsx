import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { RefreshCw, Trash2 } from 'lucide-react';
import { connectMockTerminal, openSocket } from '../../api/client';
import { WindowFrame } from '../../components/ui/WindowFrame';
import { useI18n } from '../../i18n';

export const TerminalWindow: React.FC = () => {
  const navigate = useNavigate();
  const { t } = useI18n();

  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [sessionKey, setSessionKey] = useState(0);

  const connectSession = useCallback(() => {
    setSessionKey((k) => k + 1);
  }, []);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 13.5,
      lineHeight: 1.35,
      theme: {
        background: '#090a0e',
        foreground: '#edf2f7',
        cursor: '#72d24c',
        selectionBackground: 'rgba(114, 210, 76, 0.28)',
        black: '#1a1d26',
        red: '#ff6b6b',
        green: '#5fbf3a',
        yellow: '#f6c177',
        blue: '#5da9ff',
        magenta: '#c4a7e7',
        cyan: '#56d4c4',
        white: '#e2e8f0',
      },
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    fit.fit();
    term.focus();

    termRef.current = term;
    fitRef.current = fit;

    const mockSession = connectMockTerminal(term);
    const ws = mockSession ? null : openSocket(`/terminal?cols=${term.cols}&rows=${term.rows}`);
    let cleanupConn: (() => void) | null = mockSession ?? null;
    setStatus(mockSession ? 'connected' : ws ? 'connecting' : 'disconnected');
    if (ws) {
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      const decoder = new TextDecoder();

      ws.onopen = () => {
        setStatus('connected');
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      };

      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          term.write(decoder.decode(new Uint8Array(ev.data), { stream: true }));
        } else if (typeof ev.data === 'string') {
          term.write(ev.data);
        }
      };

      ws.onclose = () => {
        setStatus('disconnected');
        term.writeln('\r\n\x1b[33m[Connection closed]\x1b[0m');
      };

      ws.onerror = () => {
        setStatus('disconnected');
      };

      const disp = term.onData((data) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data }));
        }
      });

      cleanupConn = () => {
        disp.dispose();
        // close() fires onclose later, after a reconnect has already started the next session
        // and disposed this terminal. Detach first so it cannot touch either.
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        ws.close();
        wsRef.current = null;
      };
    }

    const observer = new ResizeObserver(() => {
      try {
        fit.fit();
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      } catch {
        // ignore resize race
      }
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
      cleanupConn?.();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [sessionKey]);

  return (
    <WindowFrame onClose={() => navigate('/')} ariaLabel={t('terminal.title')}>
      <div className="flex-1 min-h-0 flex flex-col px-5 sm:px-8 pt-6 pb-24">
        <div className="flex flex-wrap items-center justify-between gap-3 pr-10 mb-4">
          <div className="flex items-center gap-3.5">
            <h1 className="text-[2.375rem] sm:text-[2.875rem] leading-none font-bold tracking-[-0.025em] text-white">
              {t('terminal.title')}
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1 text-[0.75rem] text-white/80">
              <span
                className={`h-2 w-2 rounded-full ${
                  status === 'connected'
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]'
                    : status === 'connecting'
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-[#ff5a4f]'
                }`}
              />
              {status === 'connected'
                ? t('terminal.connected')
                : status === 'connecting'
                  ? t('terminal.connecting')
                  : t('terminal.disconnected')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => termRef.current?.clear()}
              className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] px-3.5 py-1.5 text-[0.8125rem] font-medium text-white/90 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('terminal.clear')}
            </button>
            <button
              type="button"
              onClick={connectSession}
              className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:brightness-110 px-4 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('terminal.reconnect')}
            </button>
          </div>
        </div>

        {/* Full-bleed xterm container */}
        <div className="flex-1 min-h-0 rounded-[26px] bg-[#090a0e] border border-[var(--border)] p-4 overflow-hidden shadow-inner">
          <div ref={hostRef} className="h-full w-full" />
        </div>
      </div>
    </WindowFrame>
  );
};
