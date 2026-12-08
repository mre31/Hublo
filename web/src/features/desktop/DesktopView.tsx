import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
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
import { HubloLogo } from '../../components/icons/HubloIcons';
import { useLiveUsage } from '../../hooks/useUsageStream';
import { useI18n } from '../../i18n';
import { formatBytesCompact, formatRate, formatTemp } from '../../lib/format';

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

const WidgetCard: React.FC<{
  widgetId: WidgetId;
  usage: Usage | null;
  settings: Settings;
  statuses: AppStatus[];
  onOpenUsage: () => void;
  onOpenApps: () => void;
}> = ({ widgetId, usage, settings, statuses, onOpenUsage, onOpenApps }) => {
  const { t, lang } = useI18n();
  const now = useClock();

  if (widgetId === 'cpu') {
    const pct = usage ? Math.round(usage.cpu.percent) : 0;
    const temp = usage ? formatTemp(usage.cpu.temperatureC, settings.temperatureUnit) : '—';
    return (
      <motion.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.99 }}
        onClick={onOpenUsage}
        className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
      >
        <div className="flex items-center justify-between text-[12.5px] text-white/65">
          <span className="flex items-center gap-1.5 font-medium">
            <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
            {t('widget.cpu')}
          </span>
          <span className="tabular-nums text-white/50">{temp}</span>
        </div>
        <div className="mt-2">
          <div className="text-[28px] leading-none font-semibold tracking-tight text-white tabular-nums">
            {pct}%
          </div>
          <div className="mt-1.5 text-[12px] text-white/45">
            {t('widget.threads', { count: usage?.cpu.threads ?? 0 })}
          </div>
          <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
              style={{ width: `${Math.min(100, pct)}%` }}
            />
          </div>
        </div>
      </motion.button>
    );
  }

  if (widgetId === 'memory') {
    const used = usage?.memory.used ?? 0;
    const total = usage?.memory.total ?? 1;
    const pct = Math.min(100, Math.round((used / total) * 100));
    const left = Math.max(0, total - used);
    return (
      <motion.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.99 }}
        onClick={onOpenUsage}
        className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
      >
        <div className="flex items-center justify-between text-[12.5px] text-white/65">
          <span className="flex items-center gap-1.5 font-medium">
            <MemoryStick className="h-3.5 w-3.5 text-[var(--accent)]" />
            {t('widget.memory')}
          </span>
          <span className="tabular-nums text-white/50">{pct}%</span>
        </div>
        <div className="mt-2">
          <div className="text-[26px] leading-none font-semibold tracking-tight text-white tabular-nums">
            {formatBytesCompact(used)}
          </div>
          <div className="mt-1.5 text-[12px] text-white/45 tabular-nums">
            {t('widget.left', { value: formatBytesCompact(left) })}
          </div>
          <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </motion.button>
    );
  }

  if (widgetId === 'storage') {
    const used = usage?.storage.used ?? 0;
    const total = usage?.storage.total ?? 1;
    const pct = Math.min(100, Math.round((used / total) * 100));
    const left = Math.max(0, total - used);
    return (
      <motion.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.99 }}
        onClick={onOpenUsage}
        className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
      >
        <div className="flex items-center justify-between text-[12.5px] text-white/65">
          <span className="flex items-center gap-1.5 font-medium">
            <HardDrive className="h-3.5 w-3.5 text-[var(--accent)]" />
            {t('widget.storage')}
          </span>
          <span className="tabular-nums text-white/50">{pct}%</span>
        </div>
        <div className="mt-2">
          <div className="text-[26px] leading-none font-semibold tracking-tight text-white tabular-nums">
            {formatBytesCompact(used)}
          </div>
          <div className="mt-1.5 text-[12px] text-white/45 tabular-nums">
            {t('widget.left', { value: formatBytesCompact(left) })}
          </div>
          <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </motion.button>
    );
  }

  if (widgetId === 'network') {
    const rx = usage?.network.rxBytesPerSec ?? 0;
    const tx = usage?.network.txBytesPerSec ?? 0;
    return (
      <motion.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.99 }}
        onClick={onOpenUsage}
        className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
      >
        <div className="flex items-center justify-between text-[12.5px] text-white/65">
          <span className="flex items-center gap-1.5 font-medium">
            <Wifi className="h-3.5 w-3.5 text-[var(--accent)]" />
            {t('widget.network')}
          </span>
        </div>
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-[11.5px] sm:text-[12px] text-white/50 shrink-0">
              <ArrowDown className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-emerald-400" />
              {t('widget.down')}
            </span>
            <span className="text-[13.5px] sm:text-[15.5px] font-semibold text-white tabular-nums truncate">
              {formatRate(rx)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-[11.5px] sm:text-[12px] text-white/50 shrink-0">
              <ArrowUp className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-sky-400" />
              {t('widget.up')}
            </span>
            <span className="text-[13.5px] sm:text-[15.5px] font-semibold text-white/90 tabular-nums truncate">
              {formatRate(tx)}
            </span>
          </div>
        </div>
      </motion.button>
    );
  }

  if (widgetId === 'clock') {
    const timeStr = new Intl.DateTimeFormat(lang === 'tr' ? 'tr-TR' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
    const dateStr = new Intl.DateTimeFormat(lang === 'tr' ? 'tr-TR' : 'en-US', {
      weekday: 'long',
      day: 'numeric',
      month: 'short',
    }).format(now);
    return (
      <div className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px]">
        <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-white/65">
          <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
          {t('widget.clock')}
        </div>
        <div className="mt-2">
          <div className="text-[30px] leading-none font-semibold tracking-tight text-white tabular-nums">
            {timeStr}
          </div>
          <div className="mt-1.5 text-[12.5px] text-white/55 capitalize">{dateStr}</div>
        </div>
      </div>
    );
  }

  // apps-status
  const upCount = statuses.filter((s) => s.status === 'up').length;
  const totalCount = statuses.length;
  const pct = totalCount > 0 ? Math.round((upCount / totalCount) * 100) : 0;

  return (
    <motion.button
      type="button"
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.99 }}
      onClick={onOpenApps}
      className="hublo-glass-card rounded-[22px] p-4 text-left flex flex-col justify-between min-h-[116px] cursor-pointer"
    >
      <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-white/65">
        <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
        {t('widget.appsStatus')}
      </div>
      <div className="mt-2">
        <div className="text-[26px] leading-none font-semibold tracking-tight text-white tabular-nums">
          {upCount}/{totalCount}
        </div>
        <div className="mt-1.5 text-[12px] text-white/50">
          {t('widget.online', { up: upCount, total: totalCount })}
        </div>
        <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
          <div
            className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    </motion.button>
  );
};

export const DesktopView: React.FC<{
  user: User;
  settings: Settings;
  hasActiveWindow: boolean;
}> = ({ user, settings, hasActiveWindow }) => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const usage = useLiveUsage();

  const { data: apps = [] } = useQuery({
    queryKey: ['apps'],
    queryFn: api.apps,
  });

  const { data: appStatuses = [] } = useQuery({
    queryKey: ['apps-status'],
    queryFn: api.appsStatus,
    refetchInterval: 30_000,
  });

  const statusMap = useMemo(() => {
    const m = new Map<string, AppStatus>();
    for (const s of appStatuses) m.set(s.id, s);
    return m;
  }, [appStatuses]);

  const greeting = useMemo(() => {
    const hour = new Date().getHours();
    const key =
      hour >= 5 && hour < 12
        ? 'greeting.morning'
        : hour >= 12 && hour < 18
          ? 'greeting.afternoon'
          : hour >= 18 && hour < 23
            ? 'greeting.evening'
            : 'greeting.night';
    return t(key, { name: user.displayName });
  }, [t, user.displayName]);

  const activeWidgets = settings.widgets.slice(0, 4);

  return (
    <main
      aria-hidden={hasActiveWindow}
      className={`relative z-10 min-h-dvh w-full flex flex-col items-center px-4 sm:px-8 pt-10 sm:pt-14 pb-32 transition-all duration-300 ${
        hasActiveWindow ? 'scale-[0.985] opacity-65 pointer-events-none select-none' : 'opacity-100'
      }`}
    >
      {/* Top branding + Greeting */}
      <motion.header
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="flex flex-col items-center text-center"
      >
        <HubloLogo size={36} className="opacity-95 drop-shadow-[0_6px_18px_rgba(0,0,0,0.45)]" />
        <h1 className="mt-3.5 text-[30px] sm:text-[40px] font-semibold tracking-[-0.02em] text-white desktop-text-shadow">
          {greeting}
        </h1>
      </motion.header>

      {/* Widgets row (up to 4) */}
      {activeWidgets.length > 0 && (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.06 }}
          aria-label="Widgets"
          className="mt-8 w-full max-w-[920px] grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4"
        >
          {activeWidgets.map((wid) => (
            <WidgetCard
              key={wid}
              widgetId={wid}
              usage={usage}
              settings={settings}
              statuses={appStatuses}
              onOpenUsage={() => navigate('/live-usage')}
              onOpenApps={() => navigate('/apps')}
            />
          ))}
        </motion.section>
      )}

      {/* App Grid */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.42, delay: 0.12 }}
        aria-label={t('apps.title')}
        className="mt-9 sm:mt-11 w-full max-w-[920px]"
      >
        {apps.length === 0 ? (
          <div className="hublo-glass-card rounded-[24px] p-8 text-center max-w-md mx-auto">
            <p className="text-[15px] text-white/75">{t('desktop.noApps')}</p>
            <button
              type="button"
              onClick={() => navigate('/apps')}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 text-[14px] font-medium text-white cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {t('desktop.addFirstApp')}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-y-6 gap-x-3 sm:gap-x-5 justify-items-center">
            {apps.map((app) => {
              const st = statusMap.get(app.id);
              const dotColor =
                !app.healthCheck || !st || st.status === 'unknown'
                  ? 'bg-white/35'
                  : st.status === 'up'
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]'
                    : 'bg-[#ff5a4f] shadow-[0_0_8px_rgba(255,90,79,0.75)]';
              const statusTitle =
                !app.healthCheck || !st || st.status === 'unknown'
                  ? t('desktop.statusUnknown')
                  : st.status === 'up'
                    ? `${t('desktop.statusUp')}${st.latencyMs != null ? ` · ${st.latencyMs}ms` : ''}`
                    : t('desktop.statusDown');

              return (
                <motion.a
                  key={app.id}
                  href={app.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  whileHover={{ scale: 1.05, y: -2 }}
                  whileTap={{ scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 360, damping: 24 }}
                  title={app.description ? `${app.name} — ${app.description}` : app.name}
                  className="group flex flex-col items-center w-[92px] sm:w-[104px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-2xl p-1"
                >
                  <div className="relative">
                    <AppIconView
                      icon={app.icon}
                      name={app.name}
                      size={68}
                      className="transition-shadow duration-200 group-hover:shadow-[0_14px_34px_rgba(0,0,0,0.5)]"
                    />
                    {app.healthCheck && (
                      <span
                        title={statusTitle}
                        className={`absolute -top-1 -right-1 h-3 w-3 rounded-full border-2 border-[#101218] ${dotColor}`}
                      />
                    )}
                  </div>
                  <span className="mt-2.5 text-[13px] font-medium text-white/95 text-center leading-tight line-clamp-2 desktop-text-shadow">
                    {app.name}
                  </span>
                </motion.a>
              );
            })}
          </div>
        )}
      </motion.section>
    </main>
  );
};
