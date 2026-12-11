import React, { useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { api } from '../../api/client';
import { ApiError, App, AppCreatePayload, AppIcon, Container } from '../../api/types';
import { AppIconView } from '../../components/icons/AppIconView';
import { Select } from '../../components/ui/Select';
import { DialogFrame } from '../../components/ui/WindowFrame';
import { useToast } from '../../components/ui/toastContext';
import { useI18n } from '../../i18n';
import { categoryNames, suggestCategory } from '../../lib/appCategories';

const POPULAR_SLUGS = [
  'jellyfin',
  'immich',
  'home-assistant',
  'nextcloud',
  'pi-hole',
  'vaultwarden',
  'plex',
  'grafana',
  'syncthing',
  'paperless-ngx',
  'portainer',
  'sonarr',
  'radarr',
  'adguard-home',
  'gitea',
  'uptime-kuma',
];

/** A dashboard-icons slug from an app name: "Pi-hole (Home)" → "pi-hole-home", "Fotoğraflar" → "fotograflar". */
function slugify(name: string): string {
  return name
    .toLocaleLowerCase('en')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const AppFormDialog: React.FC<{
  initial?: App | null;
  containers: Container[];
  onClose: () => void;
  onSaved: () => void;
}> = ({ initial, containers, onClose, onSaved }) => {
  const { t, lang } = useI18n();
  const { pushToast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState(initial?.name ?? '');
  const [url, setUrl] = useState(initial?.url ?? 'http://');
  const [category, setCategory] = useState(initial?.category ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [iconKind, setIconKind] = useState<AppIcon['kind']>(initial?.icon.kind ?? 'dashboard');
  // One value per icon kind: switching tabs used to carry a slug into the letter or upload field
  // (or an upload path into the slug field), and the server rejected the save.
  const [iconValues, setIconValues] = useState<Partial<Record<AppIcon['kind'], string>>>(() =>
    initial ? { [initial.icon.kind]: initial.icon.value } : {},
  );
  const iconValue = iconValues[iconKind] ?? '';
  const setIconValue = (value: string) => setIconValues((prev) => ({ ...prev, [iconKind]: value }));
  const [healthCheck, setHealthCheck] = useState(initial?.healthCheck ?? true);
  const [healthUrl, setHealthUrl] = useState(initial?.healthUrl ?? '');
  const [containerId, setContainerId] = useState(initial?.containerId ?? '');
  const [uploadingIcon, setUploadingIcon] = useState(false);
  const [saving, setSaving] = useState(false);

  const nameSlug = slugify(name);
  const previewIcon: AppIcon =
    iconKind === 'dashboard' && (iconValue || nameSlug)
      ? { kind: 'dashboard', value: iconValue || nameSlug }
      : iconKind === 'upload'
        ? { kind: 'upload', value: iconValue }
        : iconKind === 'url'
          ? { kind: 'url', value: iconValue }
          : { kind: 'letter', value: iconValue || name.trim().slice(0, 2).toUpperCase() };

  const suggested = suggestCategory(name, iconKind === 'dashboard' ? iconValue : '', lang);

  // Plain autoFocus scrolls the form while the dialog is still animating in.
  const nameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameInputRef.current?.focus({ preventScroll: true });
  }, []);

  // Typing a name/slug would otherwise fire one CDN request per keystroke.
  const [shownIcon, setShownIcon] = useState<AppIcon>(previewIcon);
  useEffect(() => {
    const handle = window.setTimeout(() => setShownIcon(previewIcon), 350);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewIcon.kind, previewIcon.value]);

  const handleIconUpload = async (file: File) => {
    setUploadingIcon(true);
    try {
      const { url: uploadedUrl } = await api.uploadAppIcon(file);
      setIconKind('upload');
      setIconValues((prev) => ({ ...prev, upload: uploadedUrl }));
    } catch (error) {
      pushToast({ kind: 'error', title: error instanceof ApiError ? error.message : t('common.error') });
    } finally {
      setUploadingIcon(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) return;
    setSaving(true);
    const payload: AppCreatePayload = {
      name: name.trim(),
      url: url.trim(),
      icon: previewIcon,
      category: category.trim() || null,
      description: description.trim() || null,
      healthCheck,
      healthUrl: healthUrl.trim() || null,
      containerId: containerId || null,
    };
    try {
      if (initial) {
        await api.updateApp(initial.id, payload);
      } else {
        await api.createApp(payload);
      }
      onSaved();
      onClose();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogFrame
      onClose={onClose}
      maxWidthClass="max-w-[540px]"
      zIndexClass="z-[60]"
      ariaLabel={initial ? t('apps.editApp') : t('apps.addApp')}
    >
      <form onSubmit={handleSubmit} className="flex flex-col max-h-[80dvh]">
        <div className="px-6 pt-6 pb-4 border-b border-[var(--border)] flex items-center gap-4">
          <AppIconView icon={shownIcon} name={name || 'App'} size={54} />
          <div>
            <h2 className="text-[1.25rem] font-semibold text-white">
              {initial ? t('apps.editApp') : t('apps.addApp')}
            </h2>
            <p className="text-[0.8125rem] text-[var(--text-2)]">{url}</p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('apps.name')}</label>
              <input
                type="text"
                required
                ref={nameInputRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jellyfin"
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.875rem] text-white outline-none"
              />
            </div>
            <div>
              <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('apps.category')}</label>
              <input
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                list="app-categories"
                placeholder={
                  suggested ? t('apps.categoryAuto', { name: suggested }) : t('apps.categoryPlaceholder')
                }
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.875rem] text-white outline-none"
              />
              <datalist id="app-categories">
                {categoryNames(lang).map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </div>
          </div>

          <div>
            <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('apps.url')}</label>
            <input
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://192.168.1.24:8096"
              className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.875rem] text-white outline-none"
            />
          </div>

          <div>
            <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">{t('apps.description')}</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.875rem] text-white outline-none"
            />
          </div>

          {/* Icon picker */}
          <div className="rounded-2xl bg-[var(--surface-1)] border border-[var(--border)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[0.8125rem] font-medium text-white/90">{t('apps.icon')}</span>
              <div className="flex max-w-full items-center overflow-x-auto no-scrollbar rounded-full bg-black/30 p-0.5 border border-[var(--border)]">
                {(
                  [
                    ['dashboard', t('apps.iconDashboard')],
                    ['upload', t('apps.iconUpload')],
                    ['url', t('apps.iconUrl')],
                    ['letter', t('apps.iconLetter')],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setIconKind(k);
                      if (k === 'letter' && !iconValues.letter) {
                        setIconValues((prev) => ({ ...prev, letter: name.trim().slice(0, 2).toUpperCase() }));
                      }
                    }}
                    className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[0.75rem] font-medium transition-colors cursor-pointer ${
                      iconKind === k ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-2)] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {iconKind === 'dashboard' && (
              <div className="space-y-2.5">
                <input
                  type="text"
                  value={iconValue}
                  onChange={(e) => setIconValue(e.target.value)}
                  placeholder={t('apps.iconSlugPlaceholder')}
                  className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none"
                />
                <div className="flex flex-wrap gap-1.5">
                  {POPULAR_SLUGS.filter(
                    (s) => !iconValue.trim() || s.includes(iconValue.trim().toLowerCase()),
                  )
                    .slice(0, 10)
                    .map((slug) => (
                      <button
                        key={slug}
                        type="button"
                        onClick={() => setIconValue(slug)}
                        className={`rounded-full px-2.5 py-1 text-[0.71875rem] border transition-colors cursor-pointer ${
                          iconValue === slug
                            ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-white'
                            : 'bg-white/[0.04] border-[var(--border)] text-[var(--text-2)] hover:text-white'
                        }`}
                      >
                        {slug}
                      </button>
                    ))}
                </div>
              </div>
            )}

            {iconKind === 'upload' && (
              <div className="flex flex-wrap items-center gap-3 min-w-0">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/webp,image/jpeg"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleIconUpload(f);
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingIcon}
                  onClick={() => fileRef.current?.click()}
                  className="flex items-center gap-2 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-4 py-2 text-[0.8125rem] font-medium text-white cursor-pointer"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {uploadingIcon ? t('common.loading') : t('apps.iconUpload')}
                </button>
                <p className="text-[0.75rem] text-[var(--text-2)]">{t('apps.iconUploadFormats')}</p>
                {iconValue && <span className="text-[0.75rem] text-[var(--text-2)] truncate">{iconValue}</span>}
              </div>
            )}

            {iconKind === 'url' && (
              <input
                type="url"
                value={iconValue}
                onChange={(e) => setIconValue(e.target.value)}
                placeholder={t('apps.iconUrlPlaceholder')}
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none"
              />
            )}

            {iconKind === 'letter' && (
              <input
                type="text"
                maxLength={2}
                value={iconValue}
                onChange={(e) => setIconValue(e.target.value.toUpperCase())}
                placeholder={t('apps.iconLetterPlaceholder')}
                className="w-32 rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none uppercase"
              />
            )}
          </div>

          {/* Health check + Container link */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end">
            <div className="flex items-center justify-between rounded-2xl bg-[var(--surface-1)] border border-[var(--border)] px-4 py-2.5">
              <span className="text-[0.84375rem] text-white/90">{t('apps.healthCheck')}</span>
              <button
                type="button"
                role="switch"
                aria-checked={healthCheck}
                onClick={() => setHealthCheck((v) => !v)}
                className={`relative h-6 w-11 rounded-full transition-colors cursor-pointer ${
                  healthCheck ? 'bg-[var(--accent)]' : 'bg-white/15'
                }`}
              >
                <span
                  className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                    healthCheck ? 'translate-x-[22px]' : 'translate-x-[2px]'
                  }`}
                />
              </button>
            </div>

            <div>
              <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
                {t('apps.linkedContainer')}
              </label>
              <Select
                variant="field"
                ariaLabel={t('apps.linkedContainer')}
                value={containerId}
                onChange={setContainerId}
                options={[
                  { value: '', label: t('apps.noContainer') },
                  ...containers.map((c) => ({
                    value: c.name,
                    label: `${c.name} (${c.state})`,
                  })),
                ]}
              />
            </div>
          </div>

          {healthCheck && (
            <div>
              <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
                {t('apps.healthUrl')}
              </label>
              <input
                type="url"
                value={healthUrl}
                onChange={(e) => setHealthUrl(e.target.value)}
                placeholder={url}
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2 text-[0.84375rem] text-white outline-none"
              />
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-[var(--border)] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-4 py-2 text-[0.875rem] text-white/85 cursor-pointer"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-full bg-[var(--accent)] hover:brightness-110 px-5 py-2 text-[0.875rem] font-medium text-white cursor-pointer disabled:opacity-50"
          >
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
};
