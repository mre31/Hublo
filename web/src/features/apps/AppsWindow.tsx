import React, { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DndContext,
  DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertTriangle,
  ArrowUpCircle,
  Box,
  Edit3,
  ExternalLink,
  GripVertical,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Square,
  TerminalSquare,
  Trash2,
} from 'lucide-react';
import { api } from '../../api/client';
import { ApiError, App, AppStatus, Container, ContainerPort, ImageUpdateItem } from '../../api/types';
import { AppIconView } from '../../components/icons/AppIconView';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { WindowFrame } from '../../components/ui/WindowFrame';
import { useToast } from '../../components/ui/toastContext';
import { TranslationKey, useI18n } from '../../i18n';
import { AppFormDialog } from './AppFormDialog';
import { ContainerLogsDrawer } from './ContainerLogsDrawer';

const updateErrorKey = (code: string): TranslationKey => {
  switch (code) {
    case 'pull_failed':
      return 'apps.updateFailed.pull_failed';
    case 'rolled_back':
      return 'apps.updateFailed.rolled_back';
    case 'not_updatable':
      return 'apps.updateFailed.not_updatable';
    case 'docker_unavailable':
      return 'apps.updateFailed.docker_unavailable';
    case 'inspect_failed':
      return 'apps.updateFailed.inspect_failed';
    default:
      return 'apps.updateFailed.recreate_failed';
  }
};

/** More than this would squeeze the container's name; the rest is behind a "+N" tooltip. */
const MAX_VISIBLE_PORTS = 3;

const portLabel = (p: ContainerPort) =>
  `${p.public ? `${p.public}→${p.private}` : p.private}/${p.protocol}`;

const SortableAppTile: React.FC<{
  app: App;
  status?: AppStatus;
  editMode: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onCheckNow: () => void;
}> = ({ app, status, editMode, onEdit, onDelete, onCheckNow }) => {
  const { t } = useI18n();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: app.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 20 : undefined,
  };

  const dotColor =
    !app.healthCheck || !status || status.status === 'unknown'
      ? 'bg-white/35'
      : status.status === 'up'
        ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]'
        : 'bg-[#ff5a4f] shadow-[0_0_8px_rgba(255,90,79,0.75)]';

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group relative flex flex-col items-center rounded-[22px] p-4 border transition-[background-color,border-color,box-shadow,scale] ${
        isDragging
          ? 'bg-white/[0.12] border-[var(--accent)] shadow-2xl scale-105'
          : 'bg-white/[0.03] hover:bg-white/[0.06] border-[var(--border)]'
      }`}
    >
      {/* Drag handle */}
      <button
        type="button"
        {...attributes}
        {...listeners}
        title={t('apps.reorderHint')}
        className="absolute top-2.5 left-2.5 p-1 rounded-lg text-white/30 hover:text-white/80 hover:bg-white/10 cursor-grab active:cursor-grabbing opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>

      {/* Edit/delete controls in edit mode */}
      {editMode && (
        <div className="absolute top-2 right-2 flex items-center gap-1">
          <button
            type="button"
            onClick={onEdit}
            title={t('common.edit')}
            className="flex h-6 w-6 items-center justify-center rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
          >
            <Edit3 className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            title={t('common.delete')}
            className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--danger-soft)] hover:bg-[var(--danger)] text-white cursor-pointer"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      )}

      <a
        href={app.url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex flex-col items-center text-center mt-1"
      >
        <div className="relative">
          <AppIconView icon={app.icon} name={app.name} size={66} />
          {app.healthCheck && (
            <span
              className={`absolute -top-1 -right-1 h-3 w-3 rounded-full border-2 border-[#121318] ${dotColor}`}
            />
          )}
        </div>
        <span className="mt-3 text-[0.90625rem] font-medium text-white/95 line-clamp-1">{app.name}</span>
        <span className="mt-0.5 text-[0.75rem] text-[var(--text-3)] line-clamp-1">
          {app.category || new URL(app.url, window.location.origin).host}
        </span>
      </a>

      {/* Quick footer pill */}
      <div className="mt-3 flex items-center gap-1.5 text-[0.71875rem] text-[var(--text-2)]">
        {app.healthCheck && (
          <button
            type="button"
            onClick={onCheckNow}
            title={t('apps.checkNow')}
            className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-0.5 tabular-nums cursor-pointer transition-colors"
          >
            <RefreshCw className="h-2.5 w-2.5" />
            {status?.latencyMs != null ? `${status.latencyMs}ms` : status?.status ?? '—'}
          </button>
        )}
        <a
          href={app.url}
          target="_blank"
          rel="noopener noreferrer"
          className="p-1 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-white/70 hover:text-white"
          title={t('common.open')}
        >
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    </div>
  );
};

export const AppsWindow: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { t } = useI18n();
  const { pushToast } = useToast();

  const tab = searchParams.get('tab') === 'containers' ? 'containers' : 'apps';
  const setTab = (next: 'apps' | 'containers') => {
    setSearchParams(next === 'containers' ? { tab: 'containers' } : {}, { replace: true });
  };

  const [editMode, setEditMode] = useState(false);
  const [formApp, setFormApp] = useState<App | null | 'new'>(null);
  const [deletingApp, setDeletingApp] = useState<App | null>(null);
  const [logsTarget, setLogsTarget] = useState<{ id: string; name: string } | null>(null);
  const [busyContainer, setBusyContainer] = useState<string | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const { data: apps = [] } = useQuery({ queryKey: ['apps'], queryFn: api.apps });
  const { data: appStatuses = [] } = useQuery({
    queryKey: ['apps-status'],
    queryFn: api.appsStatus,
    refetchInterval: 30_000,
  });
  const { data: dockerStatus } = useQuery({ queryKey: ['docker-status'], queryFn: api.dockerStatus });
  const {
    data: containers = [],
    error: containersError,
    isLoading: loadingContainers,
  } = useQuery({
    queryKey: ['docker-containers'],
    queryFn: api.dockerContainers,
    retry: false,
    refetchInterval: tab === 'containers' ? 8000 : false,
  });

  const [updateTarget, setUpdateTarget] = useState<Container | null>(null);
  const { data: imageUpdates } = useQuery({
    queryKey: ['docker-updates'],
    queryFn: () => api.dockerUpdates(),
    retry: false,
    enabled: dockerStatus?.available !== false,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data?.checking || data?.items.some((item) => item.job?.state === 'running')) return 2000;
      return tab === 'containers' ? 60_000 : false;
    },
  });
  const updateByName = useMemo(
    () => new Map<string, ImageUpdateItem>((imageUpdates?.items ?? []).map((item) => [item.name, item])),
    [imageUpdates],
  );
  const availableUpdates = (imageUpdates?.items ?? []).filter(
    (item) => item.status === 'available' && containers.some((c) => c.name === item.name),
  ).length;
  const updatable = containers.filter((c) => {
    const item = updateByName.get(c.name);
    return item?.status === 'available' && item.job?.state !== 'running';
  });
  const [confirmUpdateAll, setConfirmUpdateAll] = useState(false);
  const [queueingAll, setQueueingAll] = useState(false);

  // A finished update replaces the container, so the list and stats must be read again.
  const runningUpdates = (imageUpdates?.items ?? []).filter((item) => item.job?.state === 'running').length;
  const previousRunning = React.useRef(0);
  React.useEffect(() => {
    if (previousRunning.current > 0 && runningUpdates < previousRunning.current) {
      qc.invalidateQueries({ queryKey: ['docker-containers'] });
      qc.invalidateQueries({ queryKey: ['docker-stats'] });
    }
    previousRunning.current = runningUpdates;
  }, [runningUpdates, qc]);

  const handleUpdate = async () => {
    const target = updateTarget;
    if (!target) return;
    setUpdateTarget(null);
    try {
      await api.dockerUpdateContainer(target.id);
      qc.invalidateQueries({ queryKey: ['docker-updates'] });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  // The server queues these and works through them one at a time.
  const handleUpdateAll = async () => {
    setConfirmUpdateAll(false);
    setQueueingAll(true);
    const results = await Promise.allSettled(updatable.map((c) => api.dockerUpdateContainer(c.id)));
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0) {
      pushToast({ kind: 'error', title: t('apps.updateAllFailed', { count: failed }) });
    }
    await qc.invalidateQueries({ queryKey: ['docker-updates'] });
    setQueueingAll(false);
  };

  const handleCheckUpdates = async () => {
    try {
      qc.setQueryData(['docker-updates'], await api.dockerUpdates(true));
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const dockerUnavailable =
    dockerStatus?.available === false ||
    (containersError instanceof ApiError && containersError.code === 'docker_unavailable');

  const statusMap = useMemo(() => {
    const m = new Map<string, AppStatus>();
    for (const s of appStatuses) m.set(s.id, s);
    return m;
  }, [appStatuses]);

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = apps.findIndex((a) => a.id === active.id);
    const newIdx = apps.findIndex((a) => a.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;

    const reordered = arrayMove(apps, oldIdx, newIdx);
    qc.setQueryData(['apps'], reordered);
    try {
      await api.reorderApps(reordered.map((a) => a.id));
    } catch {
      qc.invalidateQueries({ queryKey: ['apps'] });
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleDeleteApp = async () => {
    if (!deletingApp) return;
    try {
      await api.deleteApp(deletingApp.id);
      setDeletingApp(null);
      qc.invalidateQueries({ queryKey: ['apps'] });
      qc.invalidateQueries({ queryKey: ['apps-status'] });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleCheckNow = async (appId: string) => {
    try {
      await api.checkAppStatus(appId);
      qc.invalidateQueries({ queryKey: ['apps-status'] });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleContainerAction = async (id: string, action: 'start' | 'stop' | 'restart') => {
    setBusyContainer(id);
    try {
      await api.dockerContainerAction(id, action);
      qc.invalidateQueries({ queryKey: ['docker-containers'] });
      qc.invalidateQueries({ queryKey: ['docker-stats'] });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    } finally {
      setBusyContainer(null);
    }
  };

  return (
    <WindowFrame onClose={() => navigate('/')} ariaLabel={t('apps.title')}>
      <div className="flex-1 min-h-0 flex flex-col px-5 sm:px-8 pt-6 pb-24 overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 pr-10 mb-6">
          <div>
            <h1 className="text-[2.625rem] sm:text-[3.25rem] leading-none font-bold tracking-[-0.025em] text-white">
              {t('apps.title')}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Pill tabs */}
            <div className="flex items-center rounded-full bg-[var(--surface-1)] border border-[var(--border)] p-1">
              <button
                type="button"
                onClick={() => setTab('apps')}
                className={`rounded-full px-4 py-1.5 text-[0.84375rem] font-medium transition-colors cursor-pointer ${
                  tab === 'apps' ? 'bg-[var(--accent)] text-white shadow-sm' : 'text-[var(--text-2)] hover:text-white'
                }`}
              >
                {t('apps.tabApps')} ({apps.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('containers')}
                className={`rounded-full px-4 py-1.5 text-[0.84375rem] font-medium transition-colors cursor-pointer ${
                  tab === 'containers'
                    ? 'bg-[var(--accent)] text-white shadow-sm'
                    : 'text-[var(--text-2)] hover:text-white'
                }`}
              >
                {t('apps.tabContainers')} {!dockerUnavailable && `(${containers.length})`}
                {availableUpdates > 0 && (
                  <span
                    title={t('apps.updatesCount', { count: availableUpdates })}
                    className="ml-1.5 inline-block h-2 w-2 rounded-full bg-amber-400 align-middle"
                  />
                )}
              </button>
            </div>

            {tab === 'containers' && !dockerUnavailable && updatable.length > 0 && (
              <button
                type="button"
                disabled={queueingAll}
                onClick={() => setConfirmUpdateAll(true)}
                className="flex items-center gap-2 rounded-full bg-amber-400/20 hover:bg-amber-400/30 border border-amber-400/20 px-4 py-2 text-[0.84375rem] font-medium text-amber-200 cursor-pointer transition-colors disabled:opacity-60"
              >
                <ArrowUpCircle className="h-3.5 w-3.5" />
                {t('apps.updateAll')} ({updatable.length})
              </button>
            )}

            {tab === 'containers' && !dockerUnavailable && (
              <button
                type="button"
                disabled={imageUpdates?.checking}
                onClick={handleCheckUpdates}
                title={
                  imageUpdates?.checkedAt
                    ? t('apps.updatesCheckedAt', {
                        time: new Date(imageUpdates.checkedAt).toLocaleTimeString(undefined, {
                          hour: '2-digit',
                          minute: '2-digit',
                        }),
                      })
                    : undefined
                }
                className="flex items-center gap-2 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] px-4 py-2 text-[0.84375rem] font-medium text-white/90 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${imageUpdates?.checking ? 'animate-spin' : ''}`} />
                {imageUpdates?.checking ? t('apps.updatesChecking') : t('apps.updatesCheck')}
              </button>
            )}

            {tab === 'apps' && (
              <>
                <button
                  type="button"
                  onClick={() => setEditMode((v) => !v)}
                  className={`rounded-full px-4 py-2 text-[0.84375rem] font-medium border transition-colors cursor-pointer ${
                    editMode
                      ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-white'
                      : 'bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border-[var(--border)] text-white/90'
                  }`}
                >
                  {editMode ? t('apps.doneEditing') : t('apps.editMode')}
                </button>
                <button
                  type="button"
                  onClick={() => setFormApp('new')}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:brightness-110 px-4 py-2 text-[0.84375rem] font-medium text-white cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  {t('apps.addApp')}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Content panel */}
        <div className="flex-1 min-h-0 overflow-y-auto rounded-[28px] bg-[var(--surface-1)] border border-[var(--border)] p-5 sm:p-6 pb-28 sm:pb-28">
          {tab === 'apps' ? (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={apps.map((a) => a.id)} strategy={rectSortingStrategy}>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                  {apps.map((app) => (
                    <SortableAppTile
                      key={app.id}
                      app={app}
                      status={statusMap.get(app.id)}
                      editMode={editMode}
                      onEdit={() => setFormApp(app)}
                      onDelete={() => setDeletingApp(app)}
                      onCheckNow={() => handleCheckNow(app.id)}
                    />
                  ))}

                  {/* "+ Add app" tile */}
                  <button
                    type="button"
                    onClick={() => setFormApp('new')}
                    className="flex flex-col items-center justify-center min-h-[168px] rounded-[22px] border border-dashed border-white/15 hover:border-[var(--accent)] bg-white/[0.015] hover:bg-[var(--accent-soft)]/40 text-[var(--text-2)] hover:text-white transition-all cursor-pointer"
                  >
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/[0.07]">
                      <Plus className="h-6 w-6" />
                    </div>
                    <span className="mt-3 text-[0.84375rem] font-medium">{t('apps.addApp')}</span>
                  </button>
                </div>
              </SortableContext>
            </DndContext>
          ) : dockerUnavailable ? (
            <div className="flex h-full min-h-[280px] flex-col items-center justify-center text-center max-w-md mx-auto">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
                <AlertTriangle className="h-7 w-7" />
              </div>
              <h3 className="mt-4 text-[1.125rem] font-semibold text-white">{t('apps.dockerUnavailable')}</h3>
              <p className="mt-1.5 text-[0.875rem] text-[var(--text-2)]">{t('apps.dockerUnavailableDesc')}</p>
              {dockerStatus?.error && (
                <code className="mt-3 rounded-xl bg-black/40 px-3 py-1.5 text-[0.75rem] text-amber-200/80">
                  {dockerStatus.error}
                </code>
              )}
            </div>
          ) : loadingContainers ? (
            <div className="space-y-3 animate-pulse">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-16 rounded-2xl bg-white/[0.04]" />
              ))}
            </div>
          ) : containers.length === 0 ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-[var(--text-3)]">
              <Box className="h-10 w-10 mb-3 opacity-40" />
              <p>{t('apps.noContainers')}</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {containers.map((c) => {
                // A crash-looping or paused container cannot be started, only stopped or restarted.
                const canStop = c.state === 'running' || c.state === 'restarting' || c.state === 'paused';
                const busy = busyContainer === c.id;
                const update = updateByName.get(c.name);
                const job = update?.job ?? null;
                const updating = job?.state === 'running';
                const stateDot =
                  c.state === 'running'
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                    : c.state === 'restarting' || c.state === 'paused'
                      ? 'bg-amber-400'
                      : c.state === 'dead'
                        ? 'bg-[#ff5a4f]'
                        : 'bg-white/30';

                return (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-[20px] bg-white/[0.03] hover:bg-white/[0.055] border border-[var(--border)] px-4 py-3.5 transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0 max-w-full">
                      <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${stateDot}`} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-x-2 gap-y-1">
                          <span title={c.name} className="text-[0.9375rem] font-medium text-white truncate">
                            {c.name}
                          </span>
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-white/[0.07] px-2 py-0.5 text-[0.6875rem] text-[var(--text-2)]">
                            {c.status}
                          </span>
                          {job?.state === 'running' ? (
                            <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-amber-400/15 px-2 py-0.5 text-[0.6875rem] text-amber-300">
                              <RefreshCw className="h-3 w-3 animate-spin" />
                              {t(
                                job.step === 'queued'
                                  ? 'apps.updateQueued'
                                  : job.step === 'pulling'
                                    ? 'apps.updatePulling'
                                    : 'apps.updateRecreating',
                              )}
                            </span>
                          ) : job?.state === 'failed' ? (
                            <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--danger-soft)] px-2 py-0.5 text-[0.6875rem] text-[#ff847b]">
                              {t(updateErrorKey(job.error))}
                            </span>
                          ) : (
                            update?.status === 'available' && (
                              <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-400/15 px-2 py-0.5 text-[0.6875rem] text-amber-300">
                                {t('apps.updateAvailable')}
                              </span>
                            )
                          )}
                        </div>
                        <div className="mt-0.5 text-[0.78125rem] text-[var(--text-3)] truncate">
                          {c.image}
                        </div>
                      </div>
                    </div>

                    {/* Moves below the name as one block when the row is too narrow for both. */}
                    <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-4 gap-y-2">
                      {/* Ports */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {c.ports.slice(0, MAX_VISIBLE_PORTS).map((p) => (
                          <span
                            key={portLabel(p)}
                            className="whitespace-nowrap rounded-full bg-black/35 border border-[var(--border)] px-2.5 py-0.5 text-[0.71875rem] text-white/75 tabular-nums"
                            style={{ fontFamily: 'var(--font-mono)' }}
                          >
                            {portLabel(p)}
                          </span>
                        ))}
                        {c.ports.length > MAX_VISIBLE_PORTS && (
                          <span
                            title={c.ports.slice(MAX_VISIBLE_PORTS).map(portLabel).join('\n')}
                            className="rounded-full bg-black/35 border border-[var(--border)] px-2.5 py-0.5 text-[0.71875rem] text-white/75 tabular-nums"
                          >
                            +{c.ports.length - MAX_VISIBLE_PORTS}
                          </span>
                        )}
                      </div>

                      {/* Controls */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {update?.status === 'available' && !updating && (
                          <button
                            type="button"
                            onClick={() => setUpdateTarget(c)}
                            className="flex items-center gap-1.5 rounded-full bg-amber-400/20 hover:bg-amber-400/30 px-3 py-1.5 text-[0.78125rem] font-medium text-amber-200 cursor-pointer transition-colors"
                          >
                            <ArrowUpCircle className="h-3.5 w-3.5" />
                            {t('apps.updateAction')}
                          </button>
                        )}
                        {!canStop ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleContainerAction(c.id, 'start')}
                            className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:brightness-110 px-3 py-1.5 text-[0.78125rem] font-medium text-white cursor-pointer disabled:opacity-50"
                          >
                            <Play className="h-3.5 w-3.5 fill-current" />
                            {t('apps.containerStart')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleContainerAction(c.id, 'stop')}
                            className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--danger-soft)] hover:text-[#ff847b] px-3 py-1.5 text-[0.78125rem] font-medium text-white/90 cursor-pointer disabled:opacity-50 transition-colors"
                          >
                            <Square className="h-3 w-3 fill-current" />
                            {t('apps.containerStop')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleContainerAction(c.id, 'restart')}
                          title={t('apps.containerRestart')}
                          className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-white/85 cursor-pointer disabled:opacity-50"
                        >
                          <RotateCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setLogsTarget({ id: c.id, name: c.name })}
                          className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3 py-1.5 text-[0.78125rem] font-medium text-white/90 cursor-pointer"
                        >
                          <TerminalSquare className="h-3.5 w-3.5" />
                          {t('apps.containerLogs')}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Add / Edit App Dialog */}
      {formApp !== null && (
        <AppFormDialog
          initial={formApp === 'new' ? null : formApp}
          containers={containers}
          onClose={() => setFormApp(null)}
          onSaved={() => {
            qc.invalidateQueries({ queryKey: ['apps'] });
            qc.invalidateQueries({ queryKey: ['apps-status'] });
          }}
        />
      )}

      {/* Delete Confirm */}
      <ConfirmDialog
        open={Boolean(deletingApp)}
        title={t('common.delete')}
        description={t('apps.deleteConfirm', { name: deletingApp?.name ?? '' })}
        confirmLabel={t('common.delete')}
        danger
        onCancel={() => setDeletingApp(null)}
        onConfirm={handleDeleteApp}
      />

      <ConfirmDialog
        open={Boolean(updateTarget)}
        title={t('apps.updateTitle', { name: updateTarget?.name ?? '' })}
        description={
          t('apps.updateConfirm') + (updateTarget?.composeProject ? ' ' + t('apps.updateConfirmCompose') : '')
        }
        confirmLabel={t('apps.updateAction')}
        onCancel={() => setUpdateTarget(null)}
        onConfirm={handleUpdate}
      />

      <ConfirmDialog
        open={confirmUpdateAll && updatable.length > 0}
        title={t('apps.updateAllTitle', { count: updatable.length })}
        description={t('apps.updateAllConfirm', { names: updatable.map((c) => c.name).join(', ') })}
        confirmLabel={t('apps.updateAll')}
        onCancel={() => setConfirmUpdateAll(false)}
        onConfirm={handleUpdateAll}
      />

      {/* Container Logs */}
      {logsTarget && (
        <ContainerLogsDrawer
          containerId={logsTarget.id}
          containerName={logsTarget.name}
          onClose={() => setLogsTarget(null)}
        />
      )}
    </WindowFrame>
  );
};
