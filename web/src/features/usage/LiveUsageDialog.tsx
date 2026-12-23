import React, { useCallback, useMemo, useRef, useState } from 'react';
import { m } from 'framer-motion';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, MoreHorizontal, RotateCw, Square, TerminalSquare } from 'lucide-react';
import { api } from '../../api/client';
import { ApiError, type UsageHistoryRange } from '../../api/types';
import { AppIconView } from '../../components/icons/AppIconView';
import { DialogFrame } from '../../components/ui/WindowFrame';
import { useEscapeLayer } from '../../components/ui/windowLayers';
import { useToast } from '../../components/ui/toastContext';
import { useLiveUsage } from '../../hooks/useUsageStream';
import { useI18n } from '../../i18n';
import { formatBytesCompact, formatRate } from '../../lib/format';
import { barColor } from '../../lib/level';
import { ContainerLogsDrawer } from '../apps/ContainerLogsDrawer';
import { DiskList, InterfaceList, SwapList } from './UsageDetails';
import { UsageHistory } from './UsageHistory';

const TABS = ['cpu', 'memory', 'storage', 'network', 'gpu'] as const;
type MetricTab = (typeof TABS)[number];

export const LiveUsageDialog: React.FC = () => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useI18n();
  const { pushToast } = useToast();
  const usage = useLiveUsage();

  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<MetricTab>(
    () => TABS.find((tab) => tab === searchParams.get('tab')) ?? 'cpu',
  );
  const [historyRange, setHistoryRange] = useState<UsageHistoryRange>('1h');
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  useEscapeLayer(() => setMenuOpenId(null), menuOpenId !== null);
  const [logsTarget, setLogsTarget] = useState<{ id: string; name: string } | null>(null);

  // The details panel gets an explicit height so that switching metrics can animate it.
  const [panelHeight, setPanelHeight] = useState<number>();
  // While the height animates the content is taller than the panel for a moment. A scrollbar
  // appearing then would narrow the rows and make long addresses re-wrap, so hide it until the
  // transition has settled.
  const [resizing, setResizing] = useState(false);
  const resizeTimer = useRef<number | undefined>(undefined);
  const lastHeight = useRef<number | undefined>(undefined);
  const historySlot = useRef<HTMLDivElement>(null);
  const measurePanel = useCallback((content: HTMLDivElement) => {
    const panel = content.parentElement!;
    const body = panel.parentElement!;
    const update = () => {
      const room = window.innerHeight * 0.8 - panel.offsetTop - parseFloat(getComputedStyle(body).paddingBottom);
      // Two extra pixels for the panel's border.
      const next = Math.max(220, Math.min(content.offsetHeight + 2, room));
      if (lastHeight.current !== undefined && lastHeight.current !== next) {
        setResizing(true);
        window.clearTimeout(resizeTimer.current);
        resizeTimer.current = window.setTimeout(() => setResizing(false), 340);
      }
      lastHeight.current = next;
      setPanelHeight(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(content);
    if (historySlot.current) observer.observe(historySlot.current);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  const { data: apps = [] } = useQuery({ queryKey: ['apps'], queryFn: api.apps });
  const { data: stats = [], error: statsError, isPending: statsPending } = useQuery({
    queryKey: ['docker-stats'],
    queryFn: api.dockerStats,
    refetchInterval: 2500,
    retry: false,
    // Storage and network tabs show no per-container list.
    enabled: activeTab !== 'storage' && activeTab !== 'network',
  });

  const dockerUnavailable =
    statsError instanceof ApiError && statsError.code === 'docker_unavailable';

  const appByContainer = useMemo(() => {
    const m = new Map<string, (typeof apps)[number]>();
    for (const a of apps) {
      if (a.containerId) m.set(a.containerId, a);
    }
    return m;
  }, [apps]);

  const cpuPct = usage ? Math.round(usage.cpu.percent) : 0;
  const memUsed = usage?.memory.used ?? 0;
  const memTotal = usage?.memory.total ?? 1;
  const memPct = Math.min(100, Math.round((memUsed / memTotal) * 100));
  const storageUsed = usage?.storage.used ?? 0;
  const storageTotal = usage?.storage.total ?? 1;
  const storagePct = Math.min(100, Math.round((storageUsed / storageTotal) * 100));
  const gpu = usage?.gpu ?? null;
  const rx = usage?.network.rxBytesPerSec ?? 0;
  const tx = usage?.network.txBytesPerSec ?? 0;

  const sortedStats = useMemo(() => {
    const copy = [...stats];
    if (activeTab === 'memory') {
      copy.sort((a, b) => b.memoryUsed - a.memoryUsed);
    } else {
      copy.sort((a, b) => b.cpuPercent - a.cpuPercent);
    }
    return copy;
  }, [stats, activeTab]);

  const runAction = async (id: string, action: 'restart' | 'stop') => {
    setMenuOpenId(null);
    try {
      await api.dockerContainerAction(id, action);
      qc.invalidateQueries({ queryKey: ['docker-stats'] });
      qc.invalidateQueries({ queryKey: ['docker-containers'] });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  return (
    <>
      <DialogFrame
        onClose={() => navigate('/')}
        maxWidthClass="max-w-[860px]"
        zIndexClass="z-50"
        ariaLabel={t('usage.title')}
      >
        <div className="relative p-5 sm:p-6 flex flex-col max-h-[80dvh] overflow-y-auto" onClick={() => setMenuOpenId(null)}>
          {/* Title */}
          <div className="flex items-center justify-between mb-5">
            <h1 className="text-[1.375rem] font-semibold tracking-tight text-white">{t('usage.title')}</h1>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-1 text-[0.71875rem] text-white/70">
              <span className="h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse" />
              {t('usage.live')}
            </span>
          </div>

          {/* Stat Cards */}
          <div className="grid shrink-0 grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <StatCard
              active={activeTab === 'cpu'}
              onClick={() => setActiveTab('cpu')}
              label={t('widget.cpu')}
              value={`${cpuPct}%`}
              subline={t('widget.threads', { count: usage?.cpu.threads ?? 0 })}
              percent={cpuPct}
            />
            <StatCard
              active={activeTab === 'memory'}
              onClick={() => setActiveTab('memory')}
              label={t('widget.memory')}
              value={formatBytesCompact(memUsed)}
              subline={t('widget.left', { value: formatBytesCompact(Math.max(0, memTotal - memUsed)) })}
              percent={memPct}
            />
            <StatCard
              active={activeTab === 'storage'}
              onClick={() => setActiveTab('storage')}
              label={t('widget.storage')}
              value={formatBytesCompact(storageUsed)}
              subline={t('widget.left', { value: formatBytesCompact(Math.max(0, storageTotal - storageUsed)) })}
              percent={storagePct}
            />
            <StatCard
              active={activeTab === 'network'}
              onClick={() => setActiveTab('network')}
              label={t('widget.network')}
              value={`↓ ${formatRate(rx)}`}
              compact
              subline={`↑ ${formatRate(tx)}`}
            />
            <StatCard
              active={activeTab === 'gpu'}
              onClick={() => setActiveTab('gpu')}
              label={t('widget.gpu')}
              value={gpu ? `${Math.round(gpu.percent)}%` : '—'}
              subline={
                gpu
                  ? gpu.memoryUsed != null
                    ? `${formatBytesCompact(gpu.memoryUsed)} ${t('usage.memoryUsage').toLowerCase()}`
                    : gpu.name
                  : t('widget.gpuUnavailable')
              }
              percent={gpu ? gpu.percent : 0}
            />
          </div>

          <div ref={historySlot} className="flow-root shrink-0">
            {activeTab !== 'storage' && (
              <UsageHistory
                metric={activeTab}
                range={historyRange}
                onRangeChange={setHistoryRange}
                memoryTotal={memTotal}
              />
            )}
            {activeTab === 'memory' && usage && <SwapList memory={usage.memory} />}
          </div>

          {/* Details of the selected metric: disks, interfaces or containers */}
          <div
            style={{ height: panelHeight }}
            className={`mt-4 shrink-0 ${resizing ? 'overflow-y-hidden' : 'overflow-y-auto'} rounded-[18px] bg-[var(--surface-1)] border border-[var(--border)] transition-[height] duration-300 ease-out motion-reduce:transition-none`}
          >
            <div ref={measurePanel}>
              <m.div
                key={activeTab}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.25 }}
                className="divide-y divide-white/[0.05]"
              >
                {activeTab === 'storage' ? (
                  <DiskList disks={usage?.storage.disks ?? []} />
                ) : activeTab === 'network' ? (
                  <InterfaceList interfaces={usage?.network.interfaces ?? []} />
                ) : dockerUnavailable ? (
                  <div className="p-8 text-center text-[0.84375rem] text-[var(--text-2)]">
                    {t('apps.dockerUnavailable')}
                  </div>
                ) : statsPending ? (
                  <div className="p-8 text-center text-[0.84375rem] text-[var(--text-2)]">
                    {t('common.loading')}
                  </div>
                ) : sortedStats.length === 0 ? (
                  <div className="p-8 text-center text-[0.84375rem] text-[var(--text-2)]">
                    {t('usage.noContainers')}
                  </div>
                ) : (
                  sortedStats.map((c) => {
                    const linkedApp = appByContainer.get(c.name);
                    const pct =
                      activeTab === 'memory'
                        ? Math.min(100, Math.round((c.memoryUsed / Math.max(1, memTotal)) * 100))
                        : activeTab === 'gpu'
                          ? 0
                          : Math.min(100, Math.round(c.cpuPercent));

                    const metricDisplay =
                      activeTab === 'memory'
                        ? formatBytesCompact(c.memoryUsed)
                        : activeTab === 'gpu'
                          ? t('usage.notUsingGpu')
                          : `${c.cpuPercent.toFixed(1)}%`;

                    return (
                      <div
                        key={c.id}
                        className="relative flex items-center justify-between gap-3 px-4 py-3 hover:bg-white/[0.03] transition-colors"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {linkedApp ? (
                            <AppIconView icon={linkedApp.icon} name={linkedApp.name} size={26} />
                          ) : (
                            <div className="flex h-[26px] w-[26px] items-center justify-center rounded-lg bg-white/10 text-white/75">
                              <Box className="h-3.5 w-3.5" />
                            </div>
                          )}
                          <span className="text-[0.875rem] font-medium text-white/92 truncate">
                            {linkedApp?.name ?? c.name}
                          </span>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          {activeTab !== 'gpu' && (
                            <div className="hidden sm:block w-24 h-1.5 rounded-full bg-white/10 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${barColor(pct)} transition-all duration-500`}
                                style={{ width: `${Math.max(2, pct)}%` }}
                              />
                            </div>
                          )}
                          <span className="min-w-[4.875rem] text-right text-[0.8125rem] text-[var(--text-2)] tabular-nums">
                            {metricDisplay}
                          </span>
                          <div className="relative" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => setMenuOpenId((prev) => (prev === c.id ? null : c.id))}
                              aria-label="Actions"
                              className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/10 text-white/50 hover:text-white cursor-pointer"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                            {menuOpenId === c.id && (
                              <div className="hublo-popover absolute right-0 top-8 z-30 w-44 rounded-2xl p-1.5 text-[0.8125rem]">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMenuOpenId(null);
                                    setLogsTarget({ id: c.id, name: c.name });
                                  }}
                                  className="w-full flex items-center gap-2 rounded-xl px-3 py-2 text-white/90 hover:bg-white/10 cursor-pointer"
                                >
                                  <TerminalSquare className="h-3.5 w-3.5" />
                                  {t('usage.viewLogs')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => runAction(c.id, 'restart')}
                                  className="w-full flex items-center gap-2 rounded-xl px-3 py-2 text-white/90 hover:bg-white/10 cursor-pointer"
                                >
                                  <RotateCw className="h-3.5 w-3.5" />
                                  {t('usage.restartContainer')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => runAction(c.id, 'stop')}
                                  className="w-full flex items-center gap-2 rounded-xl px-3 py-2 text-[#ff7b72] hover:bg-[var(--danger-soft)] cursor-pointer"
                                >
                                  <Square className="h-3.5 w-3.5" />
                                  {t('usage.stopContainer')}
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </m.div>
            </div>
          </div>
        </div>
      </DialogFrame>

      {logsTarget && (
        <ContainerLogsDrawer
          containerId={logsTarget.id}
          containerName={logsTarget.name}
          onClose={() => setLogsTarget(null)}
        />
      )}
    </>
  );
};

const StatCard: React.FC<{
  active: boolean;
  onClick: () => void;
  label: string;
  value: string;
  subline: string;
  percent?: number;
  compact?: boolean;
}> = ({ active, onClick, label, value, subline, percent, compact }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={active}
    className={`rounded-[18px] p-3 sm:p-4 text-left border transition-all cursor-pointer flex min-w-0 flex-col min-h-24 sm:min-h-[128px] ${
      active
        ? 'bg-[var(--accent-soft)] border-[var(--accent)]/60 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
        : 'bg-[var(--surface-1)] hover:bg-white/[0.06] border-[var(--border)]'
    }`}
  >
    <div className="text-[0.78125rem] font-medium text-[var(--text-2)]">{label}</div>
    <div className={`mt-1 max-w-full wrap-anywhere ${compact ? 'text-[1rem] sm:text-[1.1875rem]' : 'text-[1.375rem] sm:text-[1.625rem]'} leading-tight font-semibold tracking-tight text-white tabular-nums`}>
      {value}
    </div>
    <div className="mt-auto max-w-full pt-2 sm:pt-3">
      <div className="text-[0.71875rem] text-[var(--text-3)] wrap-anywhere tabular-nums">{subline}</div>
      {/* A transfer rate has no ceiling, so the network card keeps the space but draws no bar. */}
      <div
        className={`mt-2 h-1.5 w-full rounded-full bg-white/10 overflow-hidden ${percent == null ? 'invisible' : ''}`}
      >
        <div
          className={`h-full rounded-full ${barColor(percent ?? 0)} transition-all duration-500`}
          style={{ width: `${Math.max(2, Math.min(100, percent ?? 0))}%` }}
        />
      </div>
    </div>
  </button>
);
