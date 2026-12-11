import React, { useCallback, useMemo, useState } from 'react';
import { m } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Clock,
  Cpu,
  HardDrive,
  MemoryStick,
  Plus,
  Wifi,
} from 'lucide-react';
import { api } from '../../api/client';
import { AppStatus, Settings, Usage, User, WidgetId } from '../../api/types';
import { AppIconView } from '../../components/icons/AppIconView';
import { Sparkline } from '../../components/ui/Sparkline';
import { useModalOpen } from '../../components/ui/windowLayers';
import { UsageSample, useLiveUsage, useUsageHistory } from '../../hooks/useUsageStream';
import { useMinuteClock } from '../../hooks/useMinuteClock';
import { useI18n } from '../../i18n';
import { groupApps } from '../../lib/appCategories';
import { dateTimeFormat, formatBytesCompact, formatRate, formatTemp } from '../../lib/format';
import { barColor, tempColor } from '../../lib/level';
import { HomeHeader } from './HomeHeader';

const ICON_PX = { small: 68, medium: 84, large: 96 };
/** Smallest space between two icons; the rest of the row is shared out evenly. */
const GAP_PX = { tight: 16, normal: 28, wide: 56 };

const NET_DOWN = '#199e70';
const NET_UP = '#3987e5';

const ClockWidget: React.FC = () => {
  const { t, lang } = useI18n();
  const now = useMinuteClock();
  const timeStr = dateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  const dateStr = dateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'short' }).format(now);
  return (
    <div className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px]">
      <div className="flex items-center gap-1.5 text-[0.78125rem] font-medium text-white/65">
        <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
        {t('widget.clock')}
      </div>
      <div className="mt-2">
        <div className="text-[1.875rem] leading-none font-semibold tracking-tight text-white tabular-nums">
          {timeStr}
        </div>
        <div className="mt-1.5 text-[0.78125rem] text-white/55 capitalize">{dateStr}</div>
      </div>
    </div>
  );
};

type UsageTab = 'cpu' | 'memory' | 'storage' | 'network';
const NO_HISTORY: UsageSample[] = [];
const NO_STATUSES: AppStatus[] = [];
const noop = () => {};

/** Subscribes to the live stream itself, so a tick re-renders only this card. */
const UsageWidget: React.FC<{
  widgetId: UsageTab;
  settings: Settings;
  onOpenUsage: (tab: UsageTab) => void;
}> = React.memo(({ widgetId, settings, onOpenUsage }) => {
  const usage = useLiveUsage();
  if (widgetId === 'cpu' || widgetId === 'network') {
    return <HistoryWidget widgetId={widgetId} usage={usage} settings={settings} onOpenUsage={onOpenUsage} />;
  }
  return (
    <WidgetCard
      widgetId={widgetId}
      usage={usage}
      history={NO_HISTORY}
      settings={settings}
      statuses={NO_STATUSES}
      onOpenUsage={onOpenUsage}
      onOpenApps={noop}
    />
  );
});

const HistoryWidget: React.FC<{
  widgetId: UsageTab;
  usage: Usage | null;
  settings: Settings;
  onOpenUsage: (tab: UsageTab) => void;
}> = ({ widgetId, usage, settings, onOpenUsage }) => {
  const history = useUsageHistory();
  return (
    <WidgetCard
      widgetId={widgetId}
      usage={usage}
      history={history}
      settings={settings}
      statuses={NO_STATUSES}
      onOpenUsage={onOpenUsage}
      onOpenApps={noop}
    />
  );
};

const WidgetCard: React.FC<{
  widgetId: WidgetId;
  usage: Usage | null;
  history: UsageSample[];
  settings: Settings;
  statuses: AppStatus[];
  onOpenUsage: (tab: 'cpu' | 'memory' | 'storage' | 'network') => void;
  onOpenApps: () => void;
}> = ({ widgetId, usage, history, settings, statuses, onOpenUsage, onOpenApps }) => {
  const { t } = useI18n();

  if (widgetId === 'cpu') {
    const pct = usage ? Math.round(usage.cpu.percent) : 0;
    const temp = usage ? formatTemp(usage.cpu.temperatureC, settings.temperatureUnit) : '—';
    return (
      <m.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.99 }}
        onClick={() => onOpenUsage('cpu')}
        className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
      >
        <div className="flex items-center justify-between text-[0.78125rem] text-white/65">
          <span className="flex items-center gap-1.5 font-medium">
            <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
            {t('widget.cpu')}
          </span>
          <span className={`tabular-nums ${tempColor(usage?.cpu.temperatureC, 'text-white/50')}`}>{temp}</span>
        </div>
        <div className="mt-2">
          <div className="flex items-end justify-between gap-3">
            <div className="text-[1.75rem] leading-none font-semibold tracking-tight text-white tabular-nums">
              {pct}%
            </div>
            <Sparkline
              samples={history}
              series={[{ value: (s) => s.cpu, color: 'var(--accent)' }]}
              max={100}
              title={t('widget.history')}
              className="h-7 min-w-0 flex-1 max-w-[96px]"
            />
          </div>
          <div className="mt-1.5 text-[0.75rem] text-white/45">
            {t('widget.threads', { count: usage?.cpu.threads ?? 0 })}
          </div>
          <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full rounded-full ${barColor(pct)} transition-all duration-500`}
              style={{ width: `${Math.min(100, pct)}%` }}
            />
          </div>
        </div>
      </m.button>
    );
  }

  if (widgetId === 'memory') {
    const used = usage?.memory.used ?? 0;
    const total = usage?.memory.total ?? 1;
    const pct = Math.min(100, Math.round((used / total) * 100));
    const left = Math.max(0, total - used);
    return (
      <m.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.99 }}
        onClick={() => onOpenUsage('memory')}
        className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
      >
        <div className="flex items-center justify-between text-[0.78125rem] text-white/65">
          <span className="flex items-center gap-1.5 font-medium">
            <MemoryStick className="h-3.5 w-3.5 text-[var(--accent)]" />
            {t('widget.memory')}
          </span>
          <span className="tabular-nums text-white/50">{pct}%</span>
        </div>
        <div className="mt-2">
          <div className="text-[1.625rem] leading-none font-semibold tracking-tight text-white tabular-nums">
            {formatBytesCompact(used)}
          </div>
          <div className="mt-1.5 text-[0.75rem] text-white/45 tabular-nums">
            {t('widget.left', { value: formatBytesCompact(left) })}
          </div>
          <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full rounded-full ${barColor(pct)} transition-all duration-500`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </m.button>
    );
  }

  if (widgetId === 'storage') {
    const used = usage?.storage.used ?? 0;
    const total = usage?.storage.total ?? 1;
    const pct = Math.min(100, Math.round((used / total) * 100));
    const left = Math.max(0, total - used);
    return (
      <m.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.99 }}
        onClick={() => onOpenUsage('storage')}
        className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
      >
        <div className="flex items-center justify-between text-[0.78125rem] text-white/65">
          <span className="flex items-center gap-1.5 font-medium">
            <HardDrive className="h-3.5 w-3.5 text-[var(--accent)]" />
            {t('widget.storage')}
          </span>
          <span className="tabular-nums text-white/50">{pct}%</span>
        </div>
        <div className="mt-2">
          <div className="text-[1.625rem] leading-none font-semibold tracking-tight text-white tabular-nums">
            {formatBytesCompact(used)}
          </div>
          <div className="mt-1.5 text-[0.75rem] text-white/45 tabular-nums">
            {t('widget.left', { value: formatBytesCompact(left) })}
          </div>
          <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full rounded-full ${barColor(pct)} transition-all duration-500`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </m.button>
    );
  }

  if (widgetId === 'network') {
    const rx = usage?.network.rxBytesPerSec ?? 0;
    const tx = usage?.network.txBytesPerSec ?? 0;
    return (
      <m.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.99 }}
        onClick={() => onOpenUsage('network')}
        className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
      >
        <div className="flex items-center justify-between text-[0.78125rem] text-white/65">
          <span className="flex items-center gap-1.5 font-medium">
            <Wifi className="h-3.5 w-3.5 text-[var(--accent)]" />
            {t('widget.network')}
          </span>
        </div>
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-[0.71875rem] sm:text-[0.75rem] text-white/50 shrink-0">
              <ArrowDown className="h-3 w-3 sm:h-3.5 sm:w-3.5" style={{ color: NET_DOWN }} />
              {t('widget.down')}
            </span>
            <span className="text-[0.84375rem] sm:text-[0.96875rem] font-semibold text-white tabular-nums truncate">
              {formatRate(rx)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-[0.71875rem] sm:text-[0.75rem] text-white/50 shrink-0">
              <ArrowUp className="h-3 w-3 sm:h-3.5 sm:w-3.5" style={{ color: NET_UP }} />
              {t('widget.up')}
            </span>
            <span className="text-[0.84375rem] sm:text-[0.96875rem] font-semibold text-white/90 tabular-nums truncate">
              {formatRate(tx)}
            </span>
          </div>
          {/* Down and up share one scale; the colors match the arrows above. */}
          <Sparkline
            samples={history}
            series={[
              { value: (s) => s.rx, color: NET_DOWN },
              { value: (s) => s.tx, color: NET_UP },
            ]}
            max={history.reduce((m, s) => Math.max(m, s.rx, s.tx), 64 * 1024)}
            title={t('widget.history')}
            className="h-5 w-full"
          />
        </div>
      </m.button>
    );
  }

  // apps-status
  const upCount = statuses.filter((s) => s.status === 'up').length;
  const totalCount = statuses.length;
  const pct = totalCount > 0 ? Math.round((upCount / totalCount) * 100) : 0;

  return (
    <m.button
      type="button"
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.99 }}
      onClick={onOpenApps}
      className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
    >
      <div className="flex items-center gap-1.5 text-[0.78125rem] font-medium text-white/65">
        <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
        {t('widget.appsStatus')}
      </div>
      <div className="mt-2">
        <div className="text-[1.625rem] leading-none font-semibold tracking-tight text-white tabular-nums">
          {upCount}/{totalCount}
        </div>
        <div className="mt-1.5 text-[0.75rem] text-white/50">
          {t('widget.online', { up: upCount, total: totalCount })}
        </div>
        <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
          <div
            className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    </m.button>
  );
};

export const DesktopView: React.FC<{
  user: User;
  settings: Settings;
  hasActiveWindow: boolean;
}> = React.memo(({ user, settings, hasActiveWindow }) => {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const openUsage = useCallback((tab: UsageTab) => navigate(`/live-usage?tab=${tab}`), [navigate]);
  const openApps = useCallback(() => navigate('/apps'), [navigate]);

  const { data: apps = [] } = useQuery({
    queryKey: ['apps'],
    queryFn: api.apps,
  });

  const { data: appStatuses = [] } = useQuery({
    queryKey: ['apps-status'],
    queryFn: api.appsStatus,
    enabled: apps.some((a) => a.healthCheck) || settings.widgets.includes('apps-status'),
    refetchInterval: hasActiveWindow ? false : 30_000,
  });

  const statusMap = useMemo(() => {
    const m = new Map<string, AppStatus>();
    for (const s of appStatuses) m.set(s.id, s);
    return m;
  }, [appStatuses]);

  const groups = useMemo(() => groupApps(apps, lang), [apps, lang]);
  const [category, setCategory] = useState<string | null>(null);
  // A category that no longer exists falls back to the full list.
  const activeGroup = groups.find((g) => g.key === category);
  const shownApps = activeGroup ? activeGroup.apps : apps;
  const pills = useMemo(
    () =>
      groups.some((g) => g.label && g.key !== 'other')
        ? [{ key: null, label: t('common.all') }, ...groups.map((g) => ({ key: g.key, label: g.label }))]
        : [],
    [groups, t],
  );

  const modalOpen = useModalOpen();
  const activeWidgets = settings.widgets.slice(0, 4);
  const iconPx = ICON_PX[settings.appIconSize] ?? ICON_PX.medium;
  const gapPx = GAP_PX[settings.appSpacing] ?? GAP_PX.normal;

  return (
    <main
      aria-hidden={hasActiveWindow}
      inert={hasActiveWindow || modalOpen}
      className={`relative z-10 min-h-dvh w-full flex flex-col items-center px-4 sm:px-8 pt-10 sm:pt-14 pb-44 transition-all duration-300 ${
        hasActiveWindow ? 'scale-[0.97] opacity-0 blur-sm pointer-events-none select-none' : 'opacity-100'
      }`}
    >
      <HomeHeader user={user} statuses={appStatuses} paused={hasActiveWindow} />

      {/* Widgets row (up to 4) */}
      {activeWidgets.length > 0 && (
        <m.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.06 }}
          aria-label="Widgets"
          className="mt-8 w-full max-w-[920px] grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4"
        >
          {activeWidgets.map((wid) =>
            wid === 'clock' ? (
              <ClockWidget key={wid} />
            ) : wid === 'cpu' || wid === 'memory' || wid === 'storage' || wid === 'network' ? (
              <UsageWidget key={wid} widgetId={wid} settings={settings} onOpenUsage={openUsage} />
            ) : (
              <WidgetCard
                key={wid}
                widgetId={wid}
                usage={null}
                history={NO_HISTORY}
                settings={settings}
                statuses={appStatuses}
                onOpenUsage={openUsage}
                onOpenApps={openApps}
              />
            ),
          )}
        </m.section>
      )}

      {/* App Grid */}
      <m.section
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.42, delay: 0.12 }}
        aria-label={t('apps.title')}
        className="mt-9 sm:mt-11 w-full max-w-[920px]"
      >
        {apps.length === 0 ? (
          <div className="hublo-glass-card rounded-[24px] p-8 text-center max-w-md mx-auto">
            <p className="text-[0.9375rem] text-white/75">{t('desktop.noApps')}</p>
            <button
              type="button"
              onClick={() => navigate('/apps')}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 text-[0.875rem] font-medium text-white cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {t('desktop.addFirstApp')}
            </button>
          </div>
        ) : (
          <>
            {pills.length > 0 && (
              <div className="mb-6 flex flex-wrap justify-start gap-2">
                {pills.map((pill) => {
                  const active = (activeGroup?.key ?? null) === pill.key;
                  return (
                    <button
                      key={pill.key ?? 'all'}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCategory(pill.key)}
                      className={`rounded-full px-4 py-1.5 text-[0.8125rem] font-medium cursor-pointer transition-colors ${
                        active ? 'bg-[var(--accent)] text-white' : 'hublo-glass-card text-white/70 hover:text-white'
                      }`}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            )}
            {/* Outer icons sit flush with the widget cards: columns are exactly one icon wide. */}
            <div
              className="grid justify-between gap-y-5"
              style={{
                gridTemplateColumns: `repeat(auto-fill, ${iconPx}px)`,
                columnGap: `min(${gapPx}px, 6vw)`,
              }}
            >
              {shownApps.map((app) => {
                // Only problems are marked: a healthy or unchecked app looks plain.
                const down = app.healthCheck && statusMap.get(app.id)?.status === 'down';

                return (
                  <m.a
                    key={app.id}
                    href={app.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    whileHover={{ scale: 1.05, y: -2 }}
                    whileTap={{ scale: 0.96 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 24 }}
                    title={[app.name, app.description, down && t('desktop.statusDown')].filter(Boolean).join(' — ')}
                    className="group flex flex-col items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-2xl"
                  >
                    <div className="relative">
                      <AppIconView
                        icon={app.icon}
                        name={app.name}
                        size={iconPx}
                        className={`transition duration-200 group-hover:shadow-[0_14px_34px_rgba(0,0,0,0.5)] ${
                          down ? 'opacity-45' : ''
                        }`}
                      />
                      {down && (
                        <span
                          role="img"
                          aria-label={t('desktop.statusDown')}
                          className="absolute -top-1 -right-1 h-3 w-3 rounded-full border-2 border-[#101218] bg-[#ff5a4f] shadow-[0_0_8px_rgba(255,90,79,0.75)]"
                        />
                      )}
                    </div>
                    {/* The name may be wider than the icon and spills evenly to both sides. */}
                    <span
                      style={{ width: iconPx + Math.min(gapPx - 4, 24) }}
                      className={`mt-2 text-[0.8125rem] font-medium ${down ? 'text-white/55' : 'text-white/95'} text-center leading-tight line-clamp-2 desktop-text-shadow`}>
                      {app.name}
                    </span>
                  </m.a>
                );
              })}
            </div>
          </>
        )}
      </m.section>
    </main>
  );
});
