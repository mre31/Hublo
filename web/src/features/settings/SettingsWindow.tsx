import React, { useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Accessibility,
  Box,
  ChevronRight,
  Download,
  Edit3,
  FileText,
  Globe,
  Grid3x3,
  HardDrive,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  Network,
  Plus,
  Search,
  Terminal,
  User as UserIcon,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import { Settings, User, Wallpaper } from '../../api/types';
import { HubloLogo } from '../../components/icons/HubloIcons';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { WindowFrame } from '../../components/ui/WindowFrame';
import { useToast } from '../../components/ui/toastContext';
import { useLiveUsage } from '../../hooks/useUsageStream';
import { useI18n } from '../../i18n';
import { formatBytesCompact, formatUptime, getWallpaperFallbackGradient, greetingKey } from '../../lib/format';
import { SettingsSubPanel } from './SettingsSubPanels';

type SettingsTab = 'all' | 'account' | 'storage' | 'system' | 'troubleshoot';

type SettingsRowDef = {
  id: string;
  group: number;
  tabs: SettingsTab[];
  title: string;
  description: string;
  icon: React.ReactNode;
  route?: string;
  trailing?: React.ReactNode;
  onClick?: () => void;
};

/** Own subscription to the 2 s usage stream, so a tick repaints only this card. */
const SidebarStorageCard: React.FC = () => {
  const { t } = useI18n();
  const usage = useLiveUsage();
  const storageUsed = usage?.storage.used ?? 0;
  const storageTotal = usage?.storage.total ?? 1;
  const storagePct = Math.min(100, Math.round((storageUsed / storageTotal) * 100));
  return (
    <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-2 text-[14px]">
        <span className="text-[var(--text-2)]">{t('settings.storage')}</span>
        <span className="tabular-nums">
          <span className="font-semibold text-white">{formatBytesCompact(storageUsed)}</span>
          <span className="text-[var(--text-2)]"> / {formatBytesCompact(storageTotal)}</span>
        </span>
      </div>
      <div className="mt-3.5 h-2 w-full rounded-full bg-white/10 overflow-hidden">
        <div
          className="h-full w-full origin-left rounded-full bg-white/90 transition-transform duration-500"
          style={{ transform: `scaleX(${Math.max(3, storagePct) / 100})` }}
        />
      </div>
    </div>
  );
};

export const SettingsWindow: React.FC<{
  user: User;
  settings: Settings;
  wallpapers: Wallpaper[];
  onLoggedOut: () => void;
}> = ({ user, settings, wallpapers, onLoggedOut }) => {
  const { section } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const [tab, setTab] = useState<SettingsTab>('all');
  const [search, setSearch] = useState('');
  const [editingDevice, setEditingDevice] = useState(false);
  const [deviceDraft, setDeviceDraft] = useState('');
  const [confirmAction, setConfirmAction] = useState<'logout' | 'restart' | 'shutdown' | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  const wpUploadRef = useRef<HTMLInputElement>(null);

  const { data: systemInfo } = useQuery({ queryKey: ['system-info'], queryFn: api.systemInfo });
  const { data: update } = useQuery({ queryKey: ['update'], queryFn: () => api.updateInfo(), retry: false });
  const newVersion = update?.available ? update.latest?.version : undefined;

  const activeWallpaper = useMemo(
    () => wallpapers.find((w) => w.id === settings.wallpaper) ?? wallpapers[0],
    [wallpapers, settings.wallpaper],
  );

  const updateSettings = async (patch: Partial<Settings>) => {
    try {
      const next = await api.updateSettings(patch);
      qc.setQueryData(['settings'], next);
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleQuickWallpaperUpload = async (file: File) => {
    try {
      const wp = await api.uploadWallpaper(file);
      qc.invalidateQueries({ queryKey: ['wallpapers'] });
      await updateSettings({ wallpaper: wp.id });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const saveDeviceName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceDraft.trim()) {
      setEditingDevice(false);
      return;
    }
    try {
      const updated = await api.updateDeviceName(deviceDraft.trim());
      qc.setQueryData(['system-info'], updated);
      setEditingDevice(false);
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const executePowerAction = async () => {
    if (!confirmAction) return;
    setActionLoading(true);
    try {
      if (confirmAction === 'logout') {
        await api.logout();
        setConfirmAction(null);
        onLoggedOut();
      } else if (confirmAction === 'restart') {
        await api.restartSystem();
        setConfirmAction(null);
        pushToast({ kind: 'info', title: t('settings.powerRequested') });
      } else if (confirmAction === 'shutdown') {
        await api.shutdownSystem();
        setConfirmAction(null);
        pushToast({ kind: 'info', title: t('settings.powerRequested') });
      }
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    } finally {
      setActionLoading(false);
    }
  };

  // Device name split: first word white, remaining muted (like settings.webp)
  const deviceName = systemInfo?.deviceName || `${user.displayName}'s Hublo`;
  const [firstWord, ...restWords] = deviceName.split(' ');
  const restDeviceName = restWords.join(' ');

  const rows: SettingsRowDef[] = useMemo(
    () => [
      {
        id: 'account',
        group: 1,
        tabs: ['all', 'account'],
        title: t('settings.account'),
        description: t('settings.accountDesc'),
        icon: <UserIcon className="h-[19px] w-[19px]" />,
        route: '/settings/account',
      },
      {
        id: 'wallpaper',
        group: 1,
        tabs: ['all', 'account'],
        title: t('settings.wallpaper'),
        description: t('settings.wallpaperDesc'),
        icon: <ImageIcon className="h-[19px] w-[19px]" />,
        route: '/settings/wallpaper',
        trailing: (
          <div
            className="flex items-center gap-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            {wallpapers.slice(0, 4).map((wp) => {
              const selected = wp.id === settings.wallpaper;
              return (
                <button
                  key={wp.id}
                  type="button"
                  title={wp.name}
                  onClick={() => updateSettings({ wallpaper: wp.id })}
                  style={{ background: getWallpaperFallbackGradient(wp.id) }}
                  className={`relative h-9 w-14 rounded-lg overflow-hidden border-2 transition-all cursor-pointer shrink-0 ${
                    selected
                      ? 'border-[var(--accent)] scale-[1.06] shadow-[0_0_12px_rgba(var(--accent-rgb),0.45)]'
                      : 'border-white/10 opacity-75 hover:opacity-100'
                  }`}
                >
                  <img
                    src={wp.thumbUrl}
                    alt={wp.name}
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                    className="h-full w-full object-cover"
                  />
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => wpUploadRef.current?.click()}
              title={t('settings.uploadWallpaper')}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] text-white/80 cursor-pointer shrink-0"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        ),
      },
      {
        id: 'widgets',
        group: 1,
        tabs: ['all', 'account'],
        title: t('settings.widgets'),
        description: t('settings.widgetsDesc'),
        icon: <LayoutGrid className="h-[19px] w-[19px]" />,
        route: '/settings/widgets',
      },
      {
        id: 'language',
        group: 1,
        tabs: ['all', 'account', 'system'],
        title: t('settings.language'),
        description: t('settings.languageDesc'),
        icon: <Globe className="h-[19px] w-[19px]" />,
        trailing: (
          <select
            aria-label={t('settings.language')}
            value={settings.language}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => updateSettings({ language: e.target.value as 'tr' | 'en' })}
            className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] px-3.5 py-1.5 text-[13.5px] font-medium text-white outline-none cursor-pointer"
          >
            <option value="tr" className="bg-[#14151a]">Türkçe</option>
            <option value="en" className="bg-[#14151a]">English</option>
          </select>
        ),
      },
      {
        id: 'app-grid',
        group: 1,
        tabs: ['all', 'account'],
        title: t('settings.appGrid'),
        description: t('settings.appGridDesc'),
        icon: <Grid3x3 className="h-[19px] w-[19px]" />,
        trailing: (
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={settings.appIconSize ?? 'medium'}
              aria-label={t('settings.appIconSize')}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => updateSettings({ appIconSize: e.target.value as Settings['appIconSize'] })}
              className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] px-3.5 py-1.5 text-[13.5px] font-medium text-white outline-none cursor-pointer"
            >
              {(['small', 'medium', 'large'] as const).map((value) => (
                <option key={value} value={value} className="bg-[#14151a]">
                  {t(`settings.appIconSize.${value}`)}
                </option>
              ))}
            </select>
            <select
              value={settings.appSpacing ?? 'normal'}
              aria-label={t('settings.appSpacing')}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => updateSettings({ appSpacing: e.target.value as Settings['appSpacing'] })}
              className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] px-3.5 py-1.5 text-[13.5px] font-medium text-white outline-none cursor-pointer"
            >
              {(['tight', 'normal', 'wide'] as const).map((value) => (
                <option key={value} value={value} className="bg-[#14151a]">
                  {t(`settings.appSpacing.${value}`)}
                </option>
              ))}
            </select>
          </div>
        ),
      },
      {
        id: 'accessibility',
        group: 1,
        tabs: ['all', 'account'],
        title: t('settings.accessibility'),
        description: t('settings.accessibilityDesc'),
        icon: <Accessibility className="h-[19px] w-[19px]" />,
        route: '/settings/accessibility',
      },
      {
        id: 'storage',
        group: 2,
        tabs: ['all', 'storage'],
        title: t('settings.storageManager'),
        description: t('settings.storageManagerDesc'),
        icon: <HardDrive className="h-[19px] w-[19px]" />,
        route: '/settings/storage',
      },
      {
        id: 'network-shares',
        group: 2,
        tabs: ['all', 'storage'],
        title: t('settings.networkShares'),
        description: t('settings.networkSharesDesc'),
        icon: <Network className="h-[19px] w-[19px]" />,
        route: '/settings/network-shares',
      },
      {
        id: 'docker',
        group: 3,
        tabs: ['all', 'system'],
        title: t('settings.docker'),
        description: t('settings.dockerDesc'),
        icon: <Box className="h-[19px] w-[19px]" />,
        route: '/settings/docker',
      },
      {
        id: 'terminal',
        group: 3,
        tabs: ['all', 'system', 'troubleshoot'],
        title: t('settings.terminal'),
        description: t('settings.terminalDesc'),
        icon: <Terminal className="h-[19px] w-[19px]" />,
        onClick: () => navigate('/terminal'),
      },
      {
        id: 'system-info',
        group: 3,
        tabs: ['all', 'system'],
        title: t('settings.systemInfo'),
        description: t('settings.systemInfoDesc'),
        icon: <Info className="h-[19px] w-[19px]" />,
        route: '/settings/system-info',
      },
      {
        id: 'updates',
        group: 3,
        tabs: ['all', 'system'],
        title: t('settings.updates'),
        description: t('settings.updatesDesc'),
        icon: <Download className="h-[19px] w-[19px]" />,
        route: '/settings/updates',
        trailing: newVersion ? (
          <span className="rounded-full bg-[var(--accent)] px-3 py-1 text-[12.5px] font-medium text-white">
            {t('settings.updateAvailable', { version: newVersion })}
          </span>
        ) : undefined,
      },
      {
        id: 'logs',
        group: 3,
        tabs: ['all', 'troubleshoot'],
        title: t('settings.logs'),
        description: t('settings.logsDesc'),
        icon: <FileText className="h-[19px] w-[19px]" />,
        route: '/settings/logs',
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, wallpapers, settings.wallpaper, settings.language, newVersion],
  );

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (q) {
        return r.title.toLowerCase().includes(q) || r.description.toLowerCase().includes(q);
      }
      return r.tabs.includes(tab);
    });
  }, [rows, tab, search]);

  const groupedRows = useMemo(() => {
    const groups = new Map<number, SettingsRowDef[]>();
    for (const r of filteredRows) {
      const list = groups.get(r.group) ?? [];
      list.push(r);
      groups.set(r.group, list);
    }
    return [...groups.values()];
  }, [filteredRows]);

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'all', label: t('settings.tabAll') },
    { id: 'account', label: t('settings.tabAccount') },
    { id: 'storage', label: t('settings.tabStorage') },
    { id: 'system', label: t('settings.tabSystem') },
    { id: 'troubleshoot', label: t('settings.tabTroubleshoot') },
  ];

  return (
    <WindowFrame onClose={() => navigate('/')} ariaLabel={t('settings.title')}>
      <input
        ref={wpUploadRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleQuickWallpaperUpload(f);
          e.target.value = '';
        }}
      />

      <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-9 pt-7 pb-28">
        {/* Title */}
        <h1 className="text-[44px] sm:text-[52px] leading-none font-bold tracking-[-0.025em] text-white mb-7">
          {t('settings.title')}
        </h1>

        <div className="flex flex-col lg:flex-row gap-8 xl:gap-10 items-start">
          {/* LEFT DEVICE COLUMN */}
          <aside className="w-full shrink-0 space-y-5 lg:sticky lg:top-0 lg:-mx-6 lg:max-h-[calc(100dvh-192px)] lg:w-[388px] lg:overflow-y-auto lg:px-6 lg:pb-3 no-scrollbar xl:w-[433px]">
            {/* Device Mini Preview Card + Avatar */}
            <div className="relative">
              <div
                style={{ background: getWallpaperFallbackGradient(activeWallpaper?.id || 'forest') }}
                className="relative aspect-[16/10] w-full rounded-[22px] overflow-hidden border-[4px] border-black/75 ring-1 ring-white/15 shadow-[0_18px_45px_rgba(0,0,0,0.55)]"
              >
                {activeWallpaper?.url && (
                  <img
                    src={activeWallpaper.url}
                    alt=""
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                )}
                <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-transparent to-black/40" />

                {/* Mini desktop UI inside preview */}
                <div className="relative h-full w-full flex flex-col items-center justify-between py-3 px-4">
                  <div className="flex flex-col items-center">
                    <HubloLogo size={14} />
                    <span className="mt-1 text-[10px] font-semibold text-white desktop-text-shadow">
                      {t(greetingKey(), { name: user.displayName })}
                    </span>
                  </div>
                  <div className="w-full max-w-[82%] grid grid-cols-4 gap-1.5">
                    {[1, 2, 3, 4].map((i) => (
                      <div key={i} className="h-5 rounded-md bg-black/45 border border-white/10" />
                    ))}
                  </div>
                  <div className="grid grid-cols-5 gap-2">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <div key={i} className="h-4 w-4 rounded-[4px] bg-white/25 border border-white/20" />
                    ))}
                  </div>
                  <div className="flex items-center gap-1 rounded-full bg-black/55 border border-white/15 px-2 py-0.5">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <span key={i} className="h-2.5 w-2.5 rounded-[3px] bg-white/60" />
                    ))}
                  </div>
                </div>
              </div>

              {/* Overlapping round avatar */}
              <button
                type="button"
                onClick={() => navigate('/settings/account')}
                title={t('settings.account')}
                className="absolute -bottom-5 -left-2 h-[68px] w-[68px] rounded-full overflow-hidden border-[3px] border-[#111216] ring-1 ring-white/25 bg-[var(--surface-2)] shadow-xl cursor-pointer flex items-center justify-center text-lg font-semibold text-white"
              >
                {user.avatarUrl ? (
                  <img src={user.avatarUrl} alt={user.displayName} className="h-full w-full object-cover" />
                ) : (
                  user.displayName.slice(0, 2).toUpperCase()
                )}
              </button>
            </div>

            {/* Device Name */}
            <div className="pt-3 text-center">
              {editingDevice ? (
                <form onSubmit={saveDeviceName} className="flex items-center justify-center gap-2">
                  <input
                    type="text"
                    autoFocus
                    value={deviceDraft}
                    onChange={(e) => setDeviceDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setEditingDevice(false);
                      }
                    }}
                    className="w-56 rounded-full bg-[var(--surface-2)] border border-[var(--accent)] px-4 py-1.5 text-center text-[18px] font-medium text-white outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-[13px] font-medium text-white cursor-pointer"
                  >
                    {t('common.save')}
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setDeviceDraft(deviceName);
                    setEditingDevice(true);
                  }}
                  title={t('settings.deviceNameEdit')}
                  className="group inline-flex items-center gap-2 text-[32px] leading-tight font-semibold tracking-[-0.02em] cursor-pointer"
                >
                  <span>
                    <span className="text-white">{firstWord}</span>
                    {restDeviceName && <span className="text-[var(--text-2)]"> {restDeviceName}</span>}
                  </span>
                  <Edit3 className="h-4 w-4 text-white/30 opacity-0 group-hover:opacity-100 transition-opacity" />
                </button>
              )}
            </div>

            {/* Device Info Rows */}
            <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] divide-y divide-white/[0.06] text-[14px]">
              <InfoRow label={t('settings.running')} value={`Hublo ${systemInfo?.hubloVersion ?? ''}`} />
              <InfoRow label={t('settings.device')} value={systemInfo?.hostname ?? 'hublo'} />
              <InfoRow label={t('settings.localIp')} value={systemInfo?.localIps[0] ?? '—'} />
              <InfoRow
                label={t('settings.uptime')}
                value={systemInfo ? formatUptime(systemInfo.uptimeSecs, lang) : '—'}
              />
            </div>

            {/* Power / Logout Buttons */}
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction('logout')}
                className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] py-2.5 px-2 text-[12.5px] sm:text-[13.5px] font-medium text-white/90 whitespace-nowrap transition-colors cursor-pointer"
              >
                {t('settings.logout')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmAction('restart')}
                className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] py-2.5 px-2 text-[12.5px] sm:text-[13.5px] font-medium text-white/90 whitespace-nowrap transition-colors cursor-pointer"
              >
                {t('settings.restart')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmAction('shutdown')}
                className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--danger-soft)] border border-[var(--border)] py-2.5 px-2 text-[12.5px] sm:text-[13.5px] font-medium text-[var(--danger)] whitespace-nowrap transition-colors cursor-pointer"
              >
                {t('settings.shutdown')}
              </button>
            </div>

            <SidebarStorageCard />
          </aside>

          {/* RIGHT SETTINGS COLUMN */}
          <section className="flex-1 min-w-0 w-full">
            {section ? (
              <SettingsSubPanel
                section={section}
                user={user}
                settings={settings}
                wallpapers={wallpapers}
                systemInfo={systemInfo}
                onUpdateSettings={updateSettings}
                onBack={() => navigate('/settings')}
              />
            ) : (
              <div className="space-y-5">
                {/* Pill tabs + Search */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center rounded-full bg-[var(--surface-1)] border border-[var(--border)] p-1 overflow-x-auto no-scrollbar max-w-full">
                    {tabs.map((item) => {
                      const active = !search.trim() && tab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setSearch('');
                            setTab(item.id);
                          }}
                          className={`rounded-full px-4 py-1.5 text-[14px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--accent)] text-white shadow-sm'
                              : 'text-[var(--text-2)] hover:text-white'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Search pill */}
                  <div className="relative w-full sm:w-[210px]">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-white/40" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={t('settings.searchPlaceholder')}
                      className="h-10 w-full rounded-full bg-[var(--surface-1)] border border-[var(--border)] focus:border-[var(--accent)] pl-10 pr-8 text-[14px] text-white placeholder:text-white/35 outline-none transition-colors"
                    />
                    {search && (
                      <button
                        type="button"
                        onClick={() => setSearch('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-white/40 hover:text-white cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Grouped Row Cards */}
                {groupedRows.length === 0 ? (
                  <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-8 text-center text-[14px] text-[var(--text-2)]">
                    {t('settings.noMatches')}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {groupedRows.map((group, gi) => (
                      <div
                        key={gi}
                        className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] divide-y divide-white/[0.06] overflow-hidden"
                      >
                        {group.map((row) => {
                          const clickable = Boolean(row.route || row.onClick);
                          return (
                            <div
                              key={row.id}
                              role={clickable ? 'button' : undefined}
                              tabIndex={clickable ? 0 : undefined}
                              onClick={() => {
                                if (row.route) navigate(row.route);
                                else row.onClick?.();
                              }}
                              onKeyDown={(e) => {
                                if (clickable && (e.key === 'Enter' || e.key === ' ')) {
                                  e.preventDefault();
                                  if (row.route) navigate(row.route);
                                  else row.onClick?.();
                                }
                              }}
                              className={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 px-5 py-4 transition-colors ${
                                clickable ? 'hover:bg-white/[0.04] cursor-pointer' : ''
                              }`}
                            >
                              <div className="flex items-center gap-4 min-w-0 flex-1">
                                {/* The size is set here so that every row, including new ones, matches. */}
                                <div className="flex h-10 w-10 shrink-0 items-center justify-center text-[var(--accent-strong)] [&>svg]:h-[27px] [&>svg]:w-[27px]">
                                  {row.icon}
                                </div>
                                <div className="min-w-0">
                                  <div className="text-[16.5px] font-medium text-white/95 leading-snug">
                                    {row.title}
                                  </div>
                                  <div className="text-[13.5px] text-[var(--text-2)] leading-snug mt-0.5">
                                    {row.description}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0 ml-auto">
                                {row.trailing}
                                {!row.trailing && clickable && (
                                  <ChevronRight className="h-4 w-4 text-white/35" />
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Confirm dialogs for Log out / Restart / Shut down */}
      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction === 'logout'
            ? t('settings.logoutConfirmTitle')
            : confirmAction === 'restart'
              ? t('settings.restartConfirmTitle')
              : t('settings.shutdownConfirmTitle')
        }
        description={
          confirmAction === 'logout'
            ? t('settings.logoutConfirmDesc')
            : confirmAction === 'restart'
              ? t('settings.restartConfirmDesc')
              : t('settings.shutdownConfirmDesc')
        }
        danger={confirmAction === 'shutdown'}
        loading={actionLoading}
        onCancel={() => setConfirmAction(null)}
        onConfirm={executePowerAction}
      />
    </WindowFrame>
  );
};

const InfoRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex items-center justify-between gap-3 px-4 py-3">
    <span className="text-[var(--text-2)]">{label}</span>
    <span className="text-white/95 font-medium tabular-nums truncate">{value}</span>
  </div>
);
