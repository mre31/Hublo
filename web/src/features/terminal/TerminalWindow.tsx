import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { RefreshCw, Trash2 } from 'lucide-react';
import { IS_MOCK, buildWsUrl } from '../../api/client';
import { mockDb } from '../../api/mock/store';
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

    let cleanupConn: (() => void) | null = null;

    if (IS_MOCK) {
      setStatus('connected');
      const prompt = () =>
        `\x1b[32m${mockDb.user.username}@${mockDb.systemInfo.hostname}\x1b[0m:\x1b[34m~\x1b[0m$ `;
      term.writeln(`\x1b[1;32mHublo Shell\x1b[0m — ${mockDb.systemInfo.os} (${mockDb.systemInfo.kernel})`);
      term.writeln('Mock terminal mode active. Type \x1b[36mhelp\x1b[0m for sample commands.\r\n');
      term.write(prompt());

      let buffer = '';
      const disp = term.onData((data) => {
        for (const ch of data) {
          if (ch === '\r') {
            term.write('\r\n');
            const cmd = buffer.trim();
            buffer = '';
            if (cmd === 'help') {
              term.writeln('Available mock commands: help, ls, whoami, uname -a, uptime, docker ps, date, clear');
            } else if (cmd === 'ls') {
              term.writeln('Apps  Backups  Documents  Downloads  Music  Photos  Videos');
            } else if (cmd === 'whoami') {
              term.writeln(mockDb.user.username);
            } else if (cmd.startsWith('uname')) {
              term.writeln(`Linux ${mockDb.systemInfo.hostname} ${mockDb.systemInfo.kernel} x86_64 GNU/Linux`);
            } else if (cmd === 'uptime') {
              term.writeln(' up 41 days,  6:22,  1 user,  load average: 0.42, 0.38, 0.31');
            } else if (cmd === 'docker ps') {
              term.writeln('CONTAINER ID   IMAGE                                        STATUS');
              for (const c of mockDb.containers.filter((x) => x.state === 'running')) {
                term.writeln(`${c.id.padEnd(15)}${c.image.slice(0, 42).padEnd(45)}${c.status}`);
              }
            } else if (cmd === 'date') {
              term.writeln(new Date().toString());
            } else if (cmd === 'clear') {
              term.clear();
            } else if (cmd) {
              term.writeln(`echo: ${cmd}`);
            }
            term.write(prompt());
          } else if (ch === '\u007f') {
            if (buffer.length > 0) {
              buffer = buffer.slice(0, -1);
              term.write('\b \b');
            }
          } else if (ch === '\u0003') {
            buffer = '';
            term.write('^C\r\n' + prompt());
          } else if (ch >= ' ') {
            buffer += ch;
            term.write(ch);
          }
        }
      });

      cleanupConn = () => disp.dispose();
    } else {
      setStatus('connecting');
      const ws = new WebSocket(buildWsUrl(`/terminal?cols=${term.cols}&rows=${term.rows}`));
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
            <h1 className="text-[38px] sm:text-[46px] leading-none font-bold tracking-[-0.025em] text-white">
              {t('terminal.title')}
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1 text-[12px] text-white/80">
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
              className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] px-3.5 py-1.5 text-[13px] font-medium text-white/90 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('terminal.clear')}
            </button>
            <button
              type="button"
              onClick={connectSession}
              className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:brightness-110 px-4 py-1.5 text-[13px] font-medium text-white cursor-pointer"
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
