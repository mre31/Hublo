import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Box,
  Check,
  HardDrive,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Upload,
} from 'lucide-react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api } from '../../api/client';
import { ApiError, NetworkShare, Settings, SystemInfo, User, Wallpaper, WidgetId } from '../../api/types';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Select } from '../../components/ui/Select';
import { useToast } from '../../components/ui/toastContext';
import { useI18n } from '../../i18n';
import { DiskHealthSection } from './DiskHealthSection';
import { formatBytes, formatUptime, getWallpaperFallbackGradient } from '../../lib/format';

const ALL_WIDGETS: WidgetId[] = ['cpu', 'memory', 'storage', 'network', 'clock', 'apps-status'];

export const SettingsSubPanel: React.FC<{
  section: string;
  user: User;
  settings: Settings;
  wallpapers: Wallpaper[];
  systemInfo?: SystemInfo;
  onUpdateSettings: (patch: Partial<Settings>) => Promise<void>;
  onBack: () => void;
}> = ({ section, user, settings, wallpapers, systemInfo, onUpdateSettings, onBack }) => {
  const { t } = useI18n();
  const titleMap: Record<string, string> = {
    account: t('settings.account'),
    wallpaper: t('settings.wallpaper'),
    widgets: t('settings.widgets'),
    accessibility: t('settings.accessibility'),
    storage: t('settings.storageManager'),
    'network-shares': t('settings.networkShares'),
    docker: t('settings.docker'),
    'system-info': t('settings.systemInfo'),
    logs: t('settings.logs'),
    updates: t('settings.updates'),
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3.5 py-1.5 text-[0.84375rem] font-medium text-white/90 cursor-pointer transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('common.back')}
        </button>
        <h2 className="text-[1.375rem] font-semibold text-white">{titleMap[section] ?? section}</h2>
      </div>

      {section === 'account' && <AccountPanel user={user} />}
      {section === 'wallpaper' && (
        <WallpaperPanel
          settings={settings}
          wallpapers={wallpapers}
          onSelect={(id) => onUpdateSettings({ wallpaper: id })}
        />
      )}
      {section === 'widgets' && (
        <WidgetsPanel
          widgets={settings.widgets}
          onChange={(widgets) => onUpdateSettings({ widgets })}
        />
      )}
      {section === 'accessibility' && (
        <AccessibilityPanel settings={settings} onUpdate={onUpdateSettings} />
      )}
      {section === 'storage' && <StorageManagerPanel />}
      {section === 'network-shares' && <NetworkSharesPanel />}
      {section === 'docker' && <DockerPanel />}
      {section === 'system-info' && <SystemInfoPanel info={systemInfo} />}
      {section === 'logs' && <SystemLogsPanel />}
      {section === 'updates' && <UpdatesPanel />}
    </div>
  );
};

const AccountPanel: React.FC<{ user: User }> = ({ user }) => {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { pushToast } = useToast();
  const avatarInput = useRef<HTMLInputElement>(null);

  const [displayName, setDisplayName] = useState(user.displayName);
  const [savingName, setSavingName] = useState(false);

  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setSavingName(true);
    try {
      await api.updateAccount({ displayName: displayName.trim() });
      qc.invalidateQueries({ queryKey: ['me'] });
      pushToast({ kind: 'success', title: t('settings.profileUpdated') });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    } finally {
      setSavingName(false);
    }
  };

  const handleAvatar = async (file: File) => {
    try {
      await api.uploadAvatar(file);
      qc.invalidateQueries({ queryKey: ['me'] });
      pushToast({ kind: 'success', title: t('settings.profileUpdated') });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const savePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPw.length < 8) {
      pushToast({ kind: 'error', title: t('onboarding.passwordTooShort') });
      return;
    }
    if (newPw !== confirmPw) {
      pushToast({ kind: 'error', title: t('onboarding.passwordMismatch') });
      return;
    }
    setSavingPw(true);
    try {
      await api.changePassword(currentPw, newPw);
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      pushToast({ kind: 'success', title: t('settings.passwordUpdated') });
    } catch (error) {
      const wrong = error instanceof ApiError && error.code === 'wrong_password';
      pushToast({ kind: 'error', title: t(wrong ? 'settings.wrongPassword' : 'common.error') });
    } finally {
      setSavingPw(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="h-16 w-16 rounded-full overflow-hidden bg-[var(--surface-2)] border border-white/15 shrink-0 flex items-center justify-center text-xl font-semibold">
            {user.avatarUrl ? (
              <img src={user.avatarUrl} alt={user.displayName} className="h-full w-full object-cover" />
            ) : (
              user.displayName.slice(0, 2).toUpperCase()
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[1rem] font-semibold text-white">{user.displayName}</div>
            <div className="text-[0.8125rem] text-[var(--text-2)]">@{user.username}</div>
          </div>
          <input
            ref={avatarInput}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleAvatar(f);
            }}
          />
          <button
            type="button"
            onClick={() => avatarInput.current?.click()}
            className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-4 py-2 text-[0.8125rem] font-medium text-white cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            {t('settings.uploadAvatar')}
          </button>
        </div>

        <form onSubmit={saveProfile} className="mt-5 flex flex-wrap sm:flex-nowrap items-end gap-3">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
              {t('onboarding.displayName')}
            </label>
            <input
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.875rem] text-white outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={savingName}
            className="rounded-full bg-[var(--accent)] hover:brightness-110 px-5 py-2 text-[0.875rem] font-medium text-white cursor-pointer disabled:opacity-50"
          >
            {savingName ? t('common.saving') : t('common.save')}
          </button>
        </form>
      </div>

      <form
        onSubmit={savePassword}
        className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-5 space-y-3.5"
      >
        <h3 className="text-[1rem] font-semibold text-white">{t('settings.changePassword')}</h3>
        <div>
          <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
            {t('settings.currentPassword')}
          </label>
          <input
            type="password"
            required
            value={currentPw}
            onChange={(e) => setCurrentPw(e.target.value)}
            className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.875rem] text-white outline-none"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
              {t('settings.newPassword')}
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.875rem] text-white outline-none"
            />
          </div>
          <div>
            <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
              {t('onboarding.passwordConfirm')}
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={confirmPw}
              onChange={(e) => setConfirmPw(e.target.value)}
              className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.875rem] text-white outline-none"
            />
          </div>
        </div>
        <div className="pt-1 flex justify-end">
          <button
            type="submit"
            disabled={savingPw}
            className="rounded-full bg-[var(--accent)] hover:brightness-110 px-5 py-2 text-[0.875rem] font-medium text-white cursor-pointer disabled:opacity-50"
          >
            {savingPw ? t('common.saving') : t('settings.changePassword')}
          </button>
        </div>
      </form>
    </div>
  );
};

const WallpaperPanel: React.FC<{
  settings: Settings;
  wallpapers: Wallpaper[];
  onSelect: (id: string) => void;
}> = ({ settings, wallpapers, onSelect }) => {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { pushToast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const handleUpload = async (file: File) => {
    setUploading(true);
    try {
      const wp = await api.uploadWallpaper(file);
      qc.invalidateQueries({ queryKey: ['wallpapers'] });
      onSelect(wp.id);
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteWallpaper(id);
      qc.invalidateQueries({ queryKey: ['wallpapers'] });
      qc.invalidateQueries({ queryKey: ['settings'] });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  return (
    <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-5 space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-[0.84375rem] text-[var(--text-2)]">{t('settings.wallpaperDesc')}</p>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleUpload(f);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
          className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:brightness-110 px-4 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer"
        >
          <Upload className="h-3.5 w-3.5" />
          {t('settings.uploadWallpaper')}
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5">
        {wallpapers.map((wp) => {
          const active = settings.wallpaper === wp.id;
          return (
            <div key={wp.id} className="group relative">
              <button
                type="button"
                onClick={() => onSelect(wp.id)}
                style={{ background: getWallpaperFallbackGradient(wp.id) }}
                className={`relative w-full aspect-[16/10] rounded-2xl overflow-hidden border-2 transition-all cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)]'
                    : 'border-white/10 hover:border-white/30'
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
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-3 py-2 flex items-center justify-between">
                  <span className="text-[0.78125rem] font-medium text-white truncate">{wp.name}</span>
                  <span
                    className="h-3 w-3 rounded-full border border-white/40 shrink-0"
                    style={{ backgroundColor: wp.accent }}
                  />
                </div>
                {active && (
                  <span className="absolute top-2 right-2 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                )}
              </button>
              {!wp.builtin && (
                <button
                  type="button"
                  onClick={() => handleDelete(wp.id)}
                  title={t('settings.deleteWallpaper')}
                  className="absolute top-2 left-2 flex h-6 w-6 items-center justify-center rounded-full bg-black/70 hover:bg-[var(--danger)] text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const WidgetsPanel: React.FC<{
  widgets: WidgetId[];
  onChange: (next: WidgetId[]) => void;
}> = ({ widgets, onChange }) => {
  const { t } = useI18n();
  const labels: Record<WidgetId, string> = {
    cpu: t('widget.cpu'),
    memory: t('widget.memory'),
    storage: t('widget.storage'),
    network: t('widget.network'),
    clock: t('widget.clock'),
    'apps-status': t('widget.appsStatus'),
  };

  const toggle = (id: WidgetId) => {
    if (widgets.includes(id)) {
      onChange(widgets.filter((w) => w !== id));
    } else if (widgets.length < 4) {
      onChange([...widgets, id]);
    }
  };

  const move = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= widgets.length) return;
    const copy = [...widgets];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    onChange(copy);
  };

  return (
    <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-5 space-y-4">
      <p className="text-[0.84375rem] text-[var(--text-2)]">{t('settings.widgetsLimit')}</p>
      <div className="divide-y divide-white/[0.06] rounded-2xl border border-[var(--border)] overflow-hidden">
        {ALL_WIDGETS.map((id) => {
          const activeIdx = widgets.indexOf(id);
          const enabled = activeIdx >= 0;
          const disabled = !enabled && widgets.length >= 4;
          return (
            <div
              key={id}
              className="flex items-center justify-between gap-3 px-4 py-3 bg-white/[0.02]"
            >
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  disabled={disabled}
                  onClick={() => toggle(id)}
                  className={`relative h-6 w-11 rounded-full transition-colors cursor-pointer disabled:opacity-35 ${
                    enabled ? 'bg-[var(--accent)]' : 'bg-white/15'
                  }`}
                >
                  <span
                    className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                      enabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
                <span className="text-[0.90625rem] font-medium text-white">{labels[id]}</span>
              </div>
              {enabled && (
                <div className="flex items-center gap-1">
                  <span className="mr-2 text-[0.75rem] text-[var(--text-3)] tabular-nums">#{activeIdx + 1}</span>
                  <button
                    type="button"
                    disabled={activeIdx === 0}
                    onClick={() => move(activeIdx, -1)}
                    className="p-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-white/80 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={activeIdx === widgets.length - 1}
                    onClick={() => move(activeIdx, 1)}
                    className="p-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-white/80 disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const AccessibilityPanel: React.FC<{
  settings: Settings;
  onUpdate: (patch: Partial<Settings>) => void;
}> = ({ settings, onUpdate }) => {
  const { t } = useI18n();

  return (
    <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] divide-y divide-white/[0.06]">
      <div className="p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[0.9375rem] font-medium text-white">{t('settings.fontSize')}</div>
        </div>
        <div className="flex items-center rounded-full bg-black/30 p-1 border border-[var(--border)]">
          {(
            [
              [1, t('settings.fontNormal')],
              [1.125, t('settings.fontLarge')],
              [1.25, t('settings.fontXLarge')],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => onUpdate({ fontScale: val })}
              className={`rounded-full px-3.5 py-1.5 text-[0.8125rem] font-medium cursor-pointer transition-colors ${
                settings.fontScale === val ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-2)] hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-5 flex items-center justify-between gap-4">
        <div>
          <div className="text-[0.9375rem] font-medium text-white">{t('settings.highContrast')}</div>
          <div className="text-[0.8125rem] text-[var(--text-2)]">{t('settings.highContrastDesc')}</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={settings.highContrast}
          onClick={() => onUpdate({ highContrast: !settings.highContrast })}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer ${
            settings.highContrast ? 'bg-[var(--accent)]' : 'bg-white/15'
          }`}
        >
          <span
            className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${
              settings.highContrast ? 'translate-x-[22px]' : 'translate-x-[2px]'
            }`}
          />
        </button>
      </div>

      <div className="p-5 flex items-center justify-between gap-4">
        <div className="text-[0.9375rem] font-medium text-white">{t('settings.tempUnit')}</div>
        <div className="flex items-center rounded-full bg-black/30 p-1 border border-[var(--border)]">
          {(['c', 'f'] as const).map((unit) => (
            <button
              key={unit}
              type="button"
              onClick={() => onUpdate({ temperatureUnit: unit })}
              className={`rounded-full px-4 py-1 text-[0.8125rem] font-medium cursor-pointer ${
                settings.temperatureUnit === unit
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--text-2)] hover:text-white'
              }`}
            >
              °{unit.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

const StorageManagerPanel: React.FC = () => {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { pushToast } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);

  const { data: devices = [], isLoading } = useQuery({
    queryKey: ['storage-devices'],
    queryFn: api.storageDevices,
  });

  const run = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id);
    try {
      await fn();
      qc.invalidateQueries({ queryKey: ['storage-devices'] });
      qc.invalidateQueries({ queryKey: ['file-locations'] });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
    <DiskHealthSection />
    <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] divide-y divide-white/[0.06]">
      {isLoading ? (
        <div className="p-6 text-[0.875rem] text-[var(--text-2)]">{t('common.loading')}</div>
      ) : (
        devices.map((dev) => (
          <div key={dev.id} className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.08] text-white/85">
                <HardDrive className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[0.9375rem] font-medium text-white truncate">
                    {dev.label || dev.model || dev.devPath}
                  </span>
                  {!dev.removable && (
                    <span className="rounded-full bg-white/10 px-2 py-0.5 text-[0.6875rem] text-white/70">
                      {t('settings.systemDisk')}
                    </span>
                  )}
                </div>
                <div className="text-[0.78125rem] text-[var(--text-2)] tabular-nums">
                  {dev.devPath} · {dev.fsType ?? '—'} · {formatBytes(dev.size)}
                  {dev.mountpoint ? ` · ${dev.mountpoint}` : ''}
                </div>
              </div>
            </div>

            {dev.removable && (
              <div className="flex items-center gap-2">
                {dev.mountpoint ? (
                  <>
                    <button
                      type="button"
                      disabled={busyId === dev.id}
                      onClick={() => run(dev.id, () => api.unmountDevice(dev.id))}
                      className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3.5 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer disabled:opacity-50"
                    >
                      {t('settings.unmount')}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === dev.id}
                      onClick={() => run(dev.id, () => api.ejectDevice(dev.id))}
                      className="rounded-full bg-[var(--danger-soft)] hover:bg-[var(--danger)]/30 px-3.5 py-1.5 text-[0.8125rem] font-medium text-[#ff847b] cursor-pointer disabled:opacity-50"
                    >
                      {t('settings.eject')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busyId === dev.id}
                    onClick={() => run(dev.id, () => api.mountDevice(dev.id))}
                    className="rounded-full bg-[var(--accent)] hover:brightness-110 px-4 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    {t('settings.mount')}
                  </button>
                )}
              </div>
            )}
          </div>
        ))
      )}
    </div>
    </>
  );
};

const NetworkSharesPanel: React.FC = () => {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { pushToast } = useToast();

  const { data: shares = [] } = useQuery({
    queryKey: ['storage-shares'],
    queryFn: api.storageShares,
  });

  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<NetworkShare | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'smb' | 'nfs'>('smb');
  const [host, setHost] = useState('');
  const [sharePath, setSharePath] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['storage-shares'] });
    qc.invalidateQueries({ queryKey: ['file-locations'] });
  };

  const destinationChanged = editing !== null && kind === 'smb'
    && (host.trim() !== editing.host || sharePath.trim() !== editing.share);

  const openForm = (share: NetworkShare | null) => {
    setEditing(share);
    setName(share?.name ?? '');
    setKind(share?.kind ?? 'smb');
    setHost(share?.host ?? '');
    setSharePath(share?.share ?? '');
    setUsername(share?.username ?? '');
    setPassword('');
    setAdding(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !host.trim() || !sharePath.trim()) return;
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        kind,
        host: host.trim(),
        share: sharePath.trim(),
        username: username.trim() || null,
        password: password || undefined,
      };
      if (editing) await api.updateShare(editing.id, payload);
      else await api.createShare(payload);
      setAdding(false);
      setPassword('');
      refresh();
    } catch (error) {
      pushToast({
        kind: 'error',
        title: error instanceof ApiError && error.code === 'share_password_required'
          ? t('settings.sharePasswordRequired')
          : error instanceof ApiError ? error.message : t('common.error'),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => openForm(null)}
          className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:brightness-110 px-4 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          {t('settings.addShare')}
        </button>
      </div>

      {adding && (
        <form
          onSubmit={handleSave}
          className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-5 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('settings.shareName')}</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="NAS Media"
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none"
              />
            </div>
            <div>
              <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('settings.shareProtocol')}</label>
              <Select
                variant="field"
                ariaLabel={t('settings.shareProtocol')}
                value={kind}
                onChange={setKind}
                options={[
                  { value: 'smb', label: 'SMB / CIFS' },
                  { value: 'nfs', label: 'NFS' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('settings.shareHost')}</label>
              <input
                type="text"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="192.168.1.50"
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none"
              />
            </div>
            <div>
              <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('settings.sharePath')}</label>
              <input
                type="text"
                required
                value={sharePath}
                onChange={(e) => setSharePath(e.target.value)}
                placeholder={kind === 'smb' ? 'media' : '/export/media'}
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none"
              />
            </div>
            {kind === 'smb' && (
              <>
                <div>
                  <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('settings.shareUsername')}</label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('settings.sharePassword')}</label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none"
                  />
                  {destinationChanged && username.trim() && (
                    <p className="mt-1 ml-1 text-[0.71875rem] text-[var(--text-2)]">
                      {t('settings.sharePasswordRequired')}
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="rounded-full bg-[var(--surface-2)] px-4 py-1.5 text-[0.8125rem] text-white/85 cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-full bg-[var(--accent)] px-5 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer"
            >
              {saving ? t('common.saving') : editing ? t('common.save') : t('common.add')}
            </button>
          </div>
        </form>
      )}

      <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] divide-y divide-white/[0.06]">
        {shares.map((s) => (
          <div key={s.id} className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
                <Server className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[0.9375rem] font-medium text-white truncate">{s.name}</span>
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[0.6875rem] uppercase text-white/75">
                    {s.kind}
                  </span>
                </div>
                <div className="text-[0.78125rem] text-[var(--text-2)] truncate">
                  {s.host} / {s.share}
                  {s.username ? ` · ${s.username}` : ''}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openForm(s)}
                aria-label={t('common.edit')}
                title={t('common.edit')}
                className="p-2 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-white cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    if (s.mounted) await api.unmountShare(s.id);
                    else await api.mountShare(s.id);
                    refresh();
                  } catch {
                    pushToast({ kind: 'error', title: t('common.error') });
                  }
                }}
                className={`rounded-full px-3.5 py-1.5 text-[0.8125rem] font-medium cursor-pointer ${
                  s.mounted
                    ? 'bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-white'
                    : 'bg-[var(--accent)] hover:brightness-110 text-white'
                }`}
              >
                {s.mounted ? t('settings.unmount') : t('settings.mount')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await api.deleteShare(s.id);
                    refresh();
                  } catch {
                    pushToast({ kind: 'error', title: t('common.error') });
                  }
                }}
                className="p-2 rounded-full bg-[var(--danger-soft)] hover:bg-[var(--danger)]/35 text-[#ff847b] cursor-pointer"
                title={t('common.delete')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

const DockerPanel: React.FC = () => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { data: status } = useQuery({ queryKey: ['docker-status'], queryFn: api.dockerStatus });

  return (
    <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-5 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-400">
            <Box className="h-5 w-5" />
          </div>
          <div>
            <div className="text-[1rem] font-semibold text-white">
              {status?.available ? t('settings.dockerHealthy') : t('apps.dockerUnavailable')}
            </div>
            <div className="text-[0.8125rem] text-[var(--text-2)]">
              {status?.version
                ? `${t('settings.dockerVersion')}: ${status.version}`
                : status?.error || '—'}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigate('/apps?tab=containers')}
          className="rounded-full bg-[var(--accent)] hover:brightness-110 px-4 py-2 text-[0.84375rem] font-medium text-white cursor-pointer"
        >
          {t('settings.openContainers')}
        </button>
      </div>
    </div>
  );
};

const SystemInfoPanel: React.FC<{ info?: SystemInfo }> = ({ info }) => {
  const { t, lang } = useI18n();
  if (!info) return null;

  const rows = [
    [t('onboarding.deviceName'), info.deviceName],
    [t('settings.hostname'), info.hostname],
    [t('settings.running'), `Hublo ${info.hubloVersion}`],
    [t('settings.os'), info.os],
    [t('settings.kernel'), info.kernel],
    [t('settings.cpuModel'), info.cpuModel],
    [t('settings.cpuThreads'), String(info.cpuThreads)],
    [t('settings.totalMemory'), formatBytes(info.memoryTotal)],
    [t('settings.localIp'), info.localIps.join(', ') || '—'],
    [t('settings.uptime'), formatUptime(info.uptimeSecs, lang)],
  ];

  return (
    <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] divide-y divide-white/[0.06]">
      {rows.map(([label, val]) => (
        <div key={label} className="flex items-center justify-between gap-4 px-5 py-3.5 text-[0.875rem]">
          <span className="text-[var(--text-2)]">{label}</span>
          <span className="text-white font-medium text-right tabular-nums break-all">{val}</span>
        </div>
      ))}
    </div>
  );
};

const SystemLogsPanel: React.FC = () => {
  const { t } = useI18n();
  const { data, isFetching, refetch } = useQuery({
    queryKey: ['system-logs'],
    queryFn: () => api.systemLogs(200),
  });

  return (
    <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
        <span className="text-[0.8125rem] text-[var(--text-2)]">hublo.service</span>
        <button
          type="button"
          onClick={() => refetch()}
          className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3 py-1 text-[0.78125rem] text-white cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          {t('common.refresh')}
        </button>
      </div>
      <pre
        className="h-[46dvh] overflow-auto bg-black/45 p-4 text-[0.75rem] leading-relaxed text-white/80 whitespace-pre-wrap break-all"
        style={{ fontFamily: 'var(--font-mono)' }}
      >
        {(data?.lines ?? []).join('\n') || t('common.loading')}
      </pre>
    </div>
  );
};

const UPDATE_TIMEOUT_MS = 5 * 60 * 1000;

const UpdatesPanel: React.FC = () => {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { pushToast } = useToast();
  const { data, isError, isFetching } = useQuery({ queryKey: ['update'], queryFn: () => api.updateInfo(), retry: false });
  const [checking, setChecking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [starting, setStarting] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const latest = data?.latest;
  // The version this page was loaded against.
  const [startVersion, setStartVersion] = useState<string | null>(null);
  if (data && startVersion === null) setStartVersion(data.currentVersion);
  // Also follow an update started from another tab.
  const installing = target ?? (data?.state === 'running' && latest ? latest.version : null);

  useEffect(() => {
    if (!installing) return;
    const started = Date.now();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const { version } = await api.health();
        if (stopped) return;
        // The installer may pick up a release newer than the one shown here.
        if (version === installing || (startVersion && version !== startVersion)) {
          // The new binary carries a new frontend.
          window.location.reload();
          return;
        }
        const info = await api.updateInfo();
        if (stopped) return;
        // Just after the request, systemd may still report an earlier failure.
        if (info.state === 'failed' && Date.now() - started > 5000) {
          qc.setQueryData(['update'], info);
          setTarget(null);
          setFailed(true);
          return;
        }
      } catch {
        // The server is restarting.
      }
      if (stopped) return;
      if (Date.now() - started > UPDATE_TIMEOUT_MS) {
        setTarget(null);
        setFailed(true);
        return;
      }
      timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [installing, startVersion, qc]);

  const check = async () => {
    setChecking(true);
    setFailed(false);
    try {
      qc.setQueryData(['update'], await api.updateInfo(true));
    } catch {
      pushToast({ kind: 'error', title: t('settings.checkFailed') });
    } finally {
      setChecking(false);
    }
  };

  const install = async () => {
    if (!latest) return;
    setStarting(true);
    setFailed(false);
    try {
      await api.installUpdate();
      setTarget(latest.version);
    } catch {
      setFailed(true);
    } finally {
      setStarting(false);
      setConfirm(false);
    }
  };

  let status = t('common.loading');
  if (isError && !data) status = t('settings.checkFailed');
  else if (installing) status = t('settings.updating');
  else if (data && !latest) status = t('settings.noReleases');
  else if (data?.available && latest) status = t('settings.updateAvailable', { version: latest.version });
  else if (data) status = t('settings.upToDate');

  return (
    <div className="space-y-4">
      <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] divide-y divide-white/[0.06] text-[0.875rem]">
        {[
          [t('settings.running'), data ? `Hublo ${data.currentVersion}` : '—'],
          [t('settings.latestVersion'), latest ? `Hublo ${latest.version}` : '—'],
        ].map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-4 px-5 py-3.5">
            <span className="text-[var(--text-2)]">{label}</span>
            <span className="text-white font-medium tabular-nums">{value}</span>
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <span role="status" className="text-white/95">{status}</span>
          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={check}
              disabled={checking || Boolean(installing)}
              className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3.5 py-1.5 text-[0.84375rem] font-medium text-white cursor-pointer disabled:opacity-50 disabled:cursor-default"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checking || isFetching || installing ? 'animate-spin' : ''}`} />
              {t('settings.checkNow')}
            </button>
            {data?.available && data.installable && !installing && (
              <button
                type="button"
                onClick={() => setConfirm(true)}
                className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-[0.84375rem] font-medium text-white cursor-pointer"
              >
                {t('settings.installUpdate')}
              </button>
            )}
          </div>
        </div>
      </div>

      {failed && <p role="alert" className="px-1 text-[0.84375rem] text-[var(--danger)]">{t('settings.updateFailed')}</p>}
      {data?.available && !data.installable && (
        <p className="px-1 text-[0.84375rem] text-[var(--text-2)]">{t('settings.updateUnavailable')}</p>
      )}

      {latest && (
        <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 className="text-[0.875rem] font-medium text-white">{t('settings.releaseNotes')}</h3>
            <a href={latest.url} target="_blank" rel="noreferrer" className="text-[0.8125rem] text-[var(--text)] underline underline-offset-2">
              {t('settings.openReleaseOnGitHub')}
            </a>
          </div>
          {latest.notes.trim() && (
            <div className="release-notes mt-3 text-[0.875rem] leading-relaxed text-[var(--text)]">
              <Markdown
                remarkPlugins={[remarkGfm]}
                urlTransform={(url) => {
                  if (!url || url.startsWith('#')) return url;
                  try {
                    return defaultUrlTransform(new URL(url, latest.url).href);
                  } catch {
                    return '';
                  }
                }}
                components={{
                  a: ({ node: _node, href, ...props }) => (
                    <a {...props} href={href} target={href?.startsWith('#') ? undefined : '_blank'} rel="noreferrer" />
                  ),
                  table: ({ children }) => (
                    <div className="overflow-x-auto">
                      <table>{children}</table>
                    </div>
                  ),
                }}
              >
                {latest.notes}
              </Markdown>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirm}
        title={t('settings.updateConfirmTitle')}
        description={t('settings.updateConfirmDesc', { version: latest?.version ?? '' })}
        loading={starting}
        onCancel={() => setConfirm(false)}
        onConfirm={install}
      />
    </div>
  );
};
