import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ClipboardPaste,
  Copy,
  Download,
  Folder as FolderIcon,
  FolderPlus,
  Globe,
  HardDrive,
  Home,
  LayoutGrid,
  List,
  Menu,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Search,
  Server,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  getFileThumbnailUrl,
  triggerFileDownload,
  triggerZipDownload,
  uploadFilesWithProgress,
} from '../../api/client';
import { FileEntry } from '../../api/types';
import { FileTypeGlyph, FolderSvg } from '../../components/icons/FileIcons';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { DialogFrame, WindowFrame } from '../../components/ui/WindowFrame';
import { useToast } from '../../components/ui/toastContext';
import { useI18n } from '../../i18n';
import { formatBytes, formatDate, getExtension, isPreviewableVideo } from '../../lib/format';
import { FilePreviewDialog } from './FilePreviewDialog';

type SpecialView = 'dir' | 'recents' | 'trash';
type SortKey = 'name' | 'size' | 'modified' | 'kind';

type ContextMenuState = {
  x: number;
  y: number;
  entry: FileEntry | null;
};

type ClipboardState = {
  mode: 'copy' | 'cut';
  paths: string[];
};

type RubberBand = {
  startX: number;
  startY: number;
  /** Item boxes in content coordinates, measured once when the drag starts. */
  items: { path: string; left: number; top: number; right: number; bottom: number }[];
  selected: Set<string>;
  frame: number;
};

const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function parseRoute(splat?: string): { view: SpecialView; path: string } {
  const clean = (splat || '').replace(/^\/+|\/+$/g, '');
  if (!clean) return { view: 'dir', path: '/home' };
  if (clean === '__recents') return { view: 'recents', path: '/home' };
  if (clean === '__trash') return { view: 'trash', path: '/home' };
  // React Router has already decoded the splat; decoding again broke names containing '%'.
  return { view: 'dir', path: '/' + clean };
}

function encodeRoute(view: SpecialView, path: string): string {
  if (view === 'recents') return '/files/__recents';
  if (view === 'trash') return '/files/__trash';
  const stripped = path.replace(/^\/+/, '');
  return `/files/${stripped.split('/').map(encodeURIComponent).join('/')}`;
}

export const FilesWindow: React.FC = () => {
  const { '*': splat } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t, lang } = useI18n();
  const { pushToast, updateToast, dismissToast } = useToast();

  const { view, path: currentPath } = useMemo(() => parseRoute(splat), [splat]);

  // History stack for back/forward buttons
  const [history, setHistory] = useState<string[]>([encodeRoute(view, currentPath)]);
  const [historyIndex, setHistoryIndex] = useState(0);

  const goTo = useCallback(
    (nextView: SpecialView, nextPath = '/home') => {
      const target = encodeRoute(nextView, nextPath);
      const sliced = history.slice(0, historyIndex + 1);
      const next = sliced[sliced.length - 1] === target ? sliced : [...sliced, target];
      setHistory(next);
      setHistoryIndex(next.length - 1);
      setSelectedPaths(new Set());
      setSearchQuery('');
      setMobileSidebarOpen(false);
      navigate(target);
    },
    [history, historyIndex, navigate],
  );

  const canBack = historyIndex > 0;
  const canForward = historyIndex < history.length - 1;

  const goBack = () => {
    if (!canBack) return;
    const idx = historyIndex - 1;
    setHistoryIndex(idx);
    setSelectedPaths(new Set());
    setSearchQuery('');
    navigate(history[idx]);
  };

  const goForward = () => {
    if (!canForward) return;
    const idx = historyIndex + 1;
    setHistoryIndex(idx);
    setSelectedPaths(new Set());
    setSearchQuery('');
    navigate(history[idx]);
  };

  // UI states
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState(true);
  const [showHidden, setShowHidden] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [lastSelectedIndex, setLastSelectedIndex] = useState<number | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [emptyTrashConfirm, setEmptyTrashConfirm] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [rubberActive, setRubberActive] = useState(false);
  const rubberRef = useRef<RubberBand | null>(null);
  const rubberBoxRef = useRef<HTMLDivElement>(null);
  // Search hits the server with a recursive walk: wait until typing pauses.
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setDebouncedSearch('');
      return;
    }
    const id = setTimeout(() => setDebouncedSearch(q), 250);
    return () => clearTimeout(id);
  }, [searchQuery]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());

  // Queries
  const { data: systemInfo } = useQuery({ queryKey: ['system-info'], queryFn: api.systemInfo });
  const { data: locations = [] } = useQuery({ queryKey: ['file-locations'], queryFn: api.fileLocations });
  const { data: favorites = [] } = useQuery({ queryKey: ['file-favorites'], queryFn: api.fileFavorites });

  const { data: dirListing, isLoading: loadingDir } = useQuery({
    queryKey: ['file-list', currentPath, showHidden],
    queryFn: () => api.fileList(currentPath, showHidden),
    enabled: view === 'dir' && !debouncedSearch,
  });

  const { data: searchResults = [], isLoading: loadingSearch } = useQuery({
    queryKey: ['file-search', currentPath, debouncedSearch],
    queryFn: () => api.fileSearch(debouncedSearch, currentPath.split('/').slice(0, 2).join('/') || '/home'),
    enabled: view === 'dir' && debouncedSearch.length > 0,
  });

  const { data: recents = [], isLoading: loadingRecents } = useQuery({
    queryKey: ['file-recents'],
    queryFn: api.fileRecents,
    enabled: view === 'recents',
  });

  const { data: trashItems = [], isLoading: loadingTrash } = useQuery({
    queryKey: ['file-trash'],
    queryFn: api.fileTrashList,
  });

  const invalidateFiles = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['file-list'] });
    qc.invalidateQueries({ queryKey: ['file-trash'] });
    qc.invalidateQueries({ queryKey: ['file-recents'] });
    qc.invalidateQueries({ queryKey: ['file-favorites'] });
    qc.invalidateQueries({ queryKey: ['file-locations'] });
    qc.invalidateQueries({ queryKey: ['file-search'] });
  }, [qc]);

  // Close menus on outside click
  useEffect(() => {
    const close = () => {
      setContextMenu(null);
      setSortMenuOpen(false);
      setUploadMenuOpen(false);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  // Raw entries for current view
  const rawEntries: FileEntry[] = useMemo(() => {
    if (view === 'recents') return recents;
    if (debouncedSearch) return searchResults;
    return dirListing?.entries ?? [];
  }, [view, recents, debouncedSearch, searchResults, dirListing]);

  // Sorted entries
  const entries = useMemo(() => {
    const list = [...rawEntries];
    list.sort((a, b) => {
      if (sortKey !== 'kind' && a.kind !== b.kind) {
        return a.kind === 'dir' ? -1 : 1;
      }
      let cmp = 0;
      if (sortKey === 'name') {
        cmp = NAME_COLLATOR.compare(a.name, b.name);
      } else if (sortKey === 'size') {
        cmp = a.size - b.size;
      } else if (sortKey === 'modified') {
        cmp = Date.parse(a.modified) - Date.parse(b.modified);
      } else if (sortKey === 'kind') {
        const ka = a.kind === 'dir' ? '0-dir' : `1-${getExtension(a.name)}`;
        const kb = b.kind === 'dir' ? '0-dir' : `1-${getExtension(b.name)}`;
        cmp = ka.localeCompare(kb);
      }
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [rawEntries, sortKey, sortAsc]);

  // Breadcrumb segments
  const breadcrumbs = useMemo(() => {
    if (view === 'recents') return [{ label: t('files.recents'), path: '' }];
    if (view === 'trash') return [{ label: t('files.trash'), path: '' }];
    const parts = currentPath.split('/').filter(Boolean);
    const out: { label: string; path: string }[] = [];
    let acc = '';
    for (let i = 0; i < parts.length; i++) {
      acc += '/' + parts[i];
      if (i === 0) {
        const loc = locations.find((l) => l.id === parts[0]);
        out.push({ label: loc?.name ?? parts[0], path: acc });
      } else {
        out.push({ label: parts[i], path: acc });
      }
    }
    return out;
  }, [view, currentPath, locations, t]);

  // Selection helpers
  const handleItemClick = (e: React.MouseEvent, entry: FileEntry, idx: number) => {
    e.stopPropagation();
    if (renamingPath === entry.path) return;

    if (e.shiftKey && lastSelectedIndex !== null) {
      const start = Math.min(lastSelectedIndex, idx);
      const end = Math.max(lastSelectedIndex, idx);
      const next = new Set(selectedPaths);
      for (let i = start; i <= end; i++) {
        if (entries[i]) next.add(entries[i].path);
      }
      setSelectedPaths(next);
    } else if (e.metaKey || e.ctrlKey) {
      const next = new Set(selectedPaths);
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
      setSelectedPaths(next);
      setLastSelectedIndex(idx);
    } else {
      setSelectedPaths(new Set([entry.path]));
      setLastSelectedIndex(idx);
    }
  };

  const handleOpenEntry = (entry: FileEntry) => {
    if (entry.kind === 'dir') {
      goTo('dir', entry.path);
    } else {
      setPreviewEntry(entry);
    }
  };

  // Rubber-band selection
  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || view === 'trash') return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-file-item="true"]')) return;
    const container = contentRef.current;
    if (!container) return;

    setSelectedPaths(new Set());
    const rect = container.getBoundingClientRect();
    const toContent = (r: DOMRect) => ({
      left: r.left - rect.left + container.scrollLeft,
      top: r.top - rect.top + container.scrollTop,
      right: r.right - rect.left + container.scrollLeft,
      bottom: r.bottom - rect.top + container.scrollTop,
    });
    const items = [...itemRefs.current.entries()].map(([path, el]) => ({
      path,
      ...toContent(el.getBoundingClientRect()),
    }));
    rubberRef.current = {
      startX: e.clientX - rect.left + container.scrollLeft,
      startY: e.clientY - rect.top + container.scrollTop,
      items,
      selected: new Set(),
      frame: 0,
    };
    setRubberActive(true);
  };

  // Moves are applied once per frame straight to the DOM; React only hears about
  // it when the set of selected items actually changes.
  useEffect(() => {
    if (!rubberActive) return;
    const container = contentRef.current;
    if (!container) return;
    let lastX = 0;
    let lastY = 0;

    const apply = () => {
      const rb = rubberRef.current;
      const box = rubberBoxRef.current;
      if (!rb) return;
      rb.frame = 0;
      const rect = container.getBoundingClientRect();
      const currentX = lastX - rect.left + container.scrollLeft;
      const currentY = lastY - rect.top + container.scrollTop;
      const left = Math.min(rb.startX, currentX);
      const right = Math.max(rb.startX, currentX);
      const top = Math.min(rb.startY, currentY);
      const bottom = Math.max(rb.startY, currentY);
      if (box) {
        box.style.display = 'block';
        box.style.transform = `translate3d(${left}px, ${top}px, 0)`;
        box.style.width = `${right - left}px`;
        box.style.height = `${bottom - top}px`;
      }
      const selected = new Set<string>();
      for (const it of rb.items) {
        if (it.left < right && it.right > left && it.top < bottom && it.bottom > top) selected.add(it.path);
      }
      const changed =
        selected.size !== rb.selected.size || [...selected].some((p) => !rb.selected.has(p));
      if (changed) {
        rb.selected = selected;
        setSelectedPaths(selected);
      }
    };

    const onMove = (e: MouseEvent) => {
      lastX = e.clientX;
      lastY = e.clientY;
      const rb = rubberRef.current;
      if (rb && !rb.frame) rb.frame = requestAnimationFrame(apply);
    };
    const onUp = () => {
      const rb = rubberRef.current;
      if (rb?.frame) cancelAnimationFrame(rb.frame);
      rubberRef.current = null;
      setRubberActive(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const rb = rubberRef.current;
      if (rb?.frame) cancelAnimationFrame(rb.frame);
    };
  }, [rubberActive]);

  // Actions
  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    try {
      await api.fileMkdir(`${currentPath.replace(/\/+$/, '')}/${name}`);
      setNewFolderOpen(false);
      setNewFolderName('');
      invalidateFiles();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleUploadList = async (files: File[]) => {
    if (!files.length || view !== 'dir') return;
    const toastId = pushToast(
      {
        kind: 'upload',
        title: `${t('files.uploading')} (${files.length})`,
        subtitle: files[0].name,
        progress: 5,
      },
      0,
    );
    try {
      await uploadFilesWithProgress(currentPath, files, (pct) => {
        updateToast(toastId, { progress: pct });
      });
      updateToast(toastId, {
        kind: 'success',
        title: t('files.uploadComplete'),
        subtitle: `${files.length} ${files.length === 1 ? files[0].name : ''}`,
        progress: 100,
      });
      invalidateFiles();
      setTimeout(() => dismissToast(toastId), 2600);
    } catch {
      // Earlier batches may already be saved.
      invalidateFiles();
      updateToast(toastId, {
        kind: 'error',
        title: t('files.uploadFailed'),
        progress: undefined,
      });
      setTimeout(() => dismissToast(toastId), 4000);
    }
  };

  const commitRename = async () => {
    if (!renamingPath) return;
    const trimmed = renameValue.trim();
    const oldName = renamingPath.split('/').pop();
    setRenamingPath(null);
    if (!trimmed || trimmed === oldName) return;
    try {
      await api.fileRename(renamingPath, trimmed);
      invalidateFiles();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleTrashSelected = async (paths: string[]) => {
    if (!paths.length) return;
    try {
      await api.fileTrash(paths);
      setSelectedPaths(new Set());
      invalidateFiles();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handlePaste = async () => {
    if (!clipboard || view !== 'dir') return;
    try {
      if (clipboard.mode === 'cut') {
        await api.fileMove(clipboard.paths, currentPath);
        setClipboard(null);
      } else {
        await api.fileCopy(clipboard.paths, currentPath);
      }
      invalidateFiles();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleDownload = (paths: string[]) => {
    if (paths.length === 0) return;
    if (paths.length === 1) {
      const entry = entries.find((e) => e.path === paths[0]);
      if (entry && entry.kind === 'file') {
        triggerFileDownload(entry.path, entry.name);
        return;
      }
    }
    triggerZipDownload(paths);
  };

  const toggleFavorite = async (dirPath: string) => {
    const exists = favorites.includes(dirPath);
    const next = exists ? favorites.filter((p) => p !== dirPath) : [...favorites, dirPath];
    try {
      await api.fileSetFavorites(next);
      qc.invalidateQueries({ queryKey: ['file-favorites'] });
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleEject = async (locId: string) => {
    try {
      // Files knows locations; eject needs the block device that backs it.
      const devices = await api.storageDevices();
      const device = devices.find((d) => d.locationId === locId);
      if (!device) throw new Error(`No block device for location ${locId}`);
      await api.ejectDevice(device.id);
      if (currentPath.startsWith(`/${locId}`)) {
        goTo('dir', '/home');
      }
      invalidateFiles();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleRestoreTrash = async (ids: string[]) => {
    try {
      await api.fileTrashRestore(ids);
      invalidateFiles();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  const handleDeleteTrash = async (ids?: string[]) => {
    try {
      await api.fileTrashDelete(ids);
      setEmptyTrashConfirm(false);
      invalidateFiles();
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    }
  };

  // Drag & drop upload handlers
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (view !== 'dir') return;
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) {
      handleUploadList(dropped);
    }
  };

  const extraLocs = locations.filter((l) => l.kind === 'home' && l.id !== 'home');
  const networkLocs = locations.filter((l) => l.kind === 'network');
  const externalLocs = locations.filter((l) => l.kind === 'external');

  // Only the query behind the visible view may show the loading state.
  const isLoading =
    view === 'trash' ? loadingTrash : view === 'recents' ? loadingRecents : debouncedSearch ? loadingSearch : loadingDir;

  const sidebarContent = (
    <div className="flex flex-col h-full select-none">
      <div className="px-4 pt-6 pb-4 flex items-center justify-between">
        <h1 className="text-[2.625rem] leading-none font-bold tracking-[-0.025em] text-white">
          {t('files.title')}
        </h1>
        <button
          type="button"
          onClick={() => setMobileSidebarOpen(false)}
          className="md:hidden p-1.5 rounded-full bg-white/10 text-white/80 cursor-pointer"
          aria-label={t('common.close')}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-24 space-y-5">
        {/* Core locations */}
        <div className="space-y-0.5">
          <SidebarRow
            active={view === 'dir' && currentPath === '/home'}
            onClick={() => goTo('dir', '/home')}
            icon={<Home className="h-[18px] w-[18px] text-[var(--accent)]" />}
            label={systemInfo?.deviceName || t('files.home')}
          />
          <SidebarRow
            active={view === 'recents'}
            onClick={() => goTo('recents')}
            icon={<Clock className="h-[18px] w-[18px] text-[var(--accent)]" />}
            label={t('files.recents')}
          />
          {extraLocs.map((loc) => (
            <SidebarRow
              key={loc.id}
              active={view === 'dir' && currentPath === loc.path}
              onClick={() => goTo('dir', loc.path)}
              icon={<HardDrive className="h-[18px] w-[18px] text-[var(--accent)]" />}
              label={loc.name}
            />
          ))}
        </div>

        {/* Favorites */}
        {favorites.length > 0 && (
          <div>
            <div className="px-2.5 mb-1.5 text-[0.75rem] font-medium text-[var(--text-3)]">
              {t('files.favorites')}
            </div>
            <div className="space-y-0.5">
              {favorites.map((fav) => {
                const name = fav.split('/').filter(Boolean).pop() || fav;
                return (
                  <SidebarRow
                    key={fav}
                    active={view === 'dir' && currentPath === fav}
                    onClick={() => goTo('dir', fav)}
                    icon={<FolderSvg size={20} />}
                    label={name}
                  />
                );
              })}
            </div>
          </div>
        )}

        {/* Network devices */}
        <div>
          <div className="px-2.5 mb-1.5 flex items-center justify-between text-[0.75rem] font-medium text-[var(--text-3)]">
            <span className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-sky-400" />
              {t('files.networkDevices')}
            </span>
            <button
              type="button"
              onClick={() => navigate('/settings/network-shares')}
              title={t('settings.addShare')}
              className="p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-0.5">
            {networkLocs.map((loc) => (
              <SidebarRow
                key={loc.id}
                active={view === 'dir' && currentPath.startsWith(loc.path)}
                onClick={() => goTo('dir', loc.path)}
                icon={<Server className="h-[18px] w-[18px] text-sky-300" />}
                label={loc.name}
              />
            ))}
          </div>
        </div>

        {/* External storage */}
        {externalLocs.length > 0 && (
          <div>
            <div className="px-2.5 mb-1.5 text-[0.75rem] font-medium text-[var(--text-3)]">
              {t('files.externalStorage')}
            </div>
            <div className="space-y-0.5">
              {externalLocs.map((loc) => (
                <div
                  key={loc.id}
                  className={`group flex items-center justify-between rounded-[10px] px-2.5 h-9 text-[0.84375rem] transition-colors ${
                    view === 'dir' && currentPath.startsWith(loc.path)
                      ? 'bg-[var(--surface-3)] text-white border border-white/[0.08]'
                      : 'text-white/75 hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => goTo('dir', loc.path)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <HardDrive className="h-[18px] w-[18px] shrink-0 text-white/70" />
                    <span className="truncate">{loc.name}</span>
                  </button>
                  {loc.ejectable && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleEject(loc.id);
                      }}
                      title={t('files.eject')}
                      className="p-1 rounded hover:bg-white/15 text-white/50 hover:text-white cursor-pointer"
                    >
                      <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                        <path d="M8 3.5L3 9.5h10L8 3.5zM3 11.5h10V13H3v-1.5z" />
                      </svg>
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Trash */}
        <div className="pt-2 border-t border-[var(--border)]">
          <SidebarRow
            active={view === 'trash'}
            onClick={() => goTo('trash')}
            icon={<Trash2 className="h-[18px] w-[18px] text-white/75" />}
            label={t('files.trash')}
            badge={trashItems.length > 0 ? trashItems.length : undefined}
          />
        </div>
      </div>
    </div>
  );

  return (
    <WindowFrame onClose={() => navigate('/')} ariaLabel={t('files.title')}>
      {/* Hidden file inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = '';
          handleUploadList(list);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = '';
          handleUploadList(list);
        }}
      />

      <div className="flex flex-1 min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden md:flex w-[240px] shrink-0 flex-col pl-3">{sidebarContent}</aside>

        {/* Mobile Drawer Sidebar */}
        {mobileSidebarOpen && (
          <div className="fixed inset-0 z-40 md:hidden flex">
            <div className="w-[270px] max-w-[82vw] h-full bg-[#111216]/95 backdrop-blur-2xl border-r border-white/10">
              {sidebarContent}
            </div>
            <div className="flex-1 bg-black/50" onClick={() => setMobileSidebarOpen(false)} />
          </div>
        )}

        {/* Main Column */}
        <div className="flex-1 min-w-0 flex flex-col pr-4 md:pr-6 pl-4 md:pl-2 pt-4 md:pt-6 pb-20 md:pb-6">
          {/* Top toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 mb-4 pr-11 md:pr-14">
            {/* Left: sidebar toggle (mobile) + back/forward + breadcrumb */}
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(true)}
                aria-label={t('files.sidebarToggle')}
                className="md:hidden flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-2)] text-white/80 cursor-pointer"
              >
                <Menu className="h-4 w-4" />
              </button>

              <button
                type="button"
                disabled={!canBack}
                onClick={goBack}
                aria-label={t('common.back')}
                className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/10 text-white/75 disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={!canForward}
                onClick={goForward}
                aria-label={t('common.next')}
                className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/10 text-white/75 disabled:opacity-30 cursor-pointer disabled:cursor-default transition-colors"
              >
                <ChevronRight className="h-4 w-4" />
              </button>

              <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-[0.84375rem] min-w-0 ml-1 overflow-x-auto no-scrollbar">
                {breadcrumbs.map((crumb, i) => {
                  const isLast = i === breadcrumbs.length - 1;
                  return (
                    <React.Fragment key={crumb.path || crumb.label}>
                      {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-white/30 shrink-0" />}
                      <button
                        type="button"
                        disabled={!crumb.path}
                        onClick={() => crumb.path && goTo('dir', crumb.path)}
                        className={`flex items-center gap-1.5 rounded-lg px-1.5 py-1 truncate transition-colors ${
                          isLast
                            ? 'text-white font-medium'
                            : 'text-[var(--text-2)] hover:text-white hover:bg-white/[0.06] cursor-pointer'
                        }`}
                      >
                        {i === 0 && view === 'dir' ? (
                          <Home className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                        ) : i > 0 ? (
                          <FolderIcon className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                        ) : null}
                        <span className="truncate max-w-[140px]">{crumb.label}</span>
                      </button>
                    </React.Fragment>
                  );
                })}
              </nav>
            </div>

            {/* Right: Folder, Upload, Search, Grid/List, Sort */}
            <div className="flex items-center gap-2 flex-wrap">
              {view === 'dir' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setNewFolderName('');
                      setNewFolderOpen(true);
                    }}
                    className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] px-3.5 h-8 text-[0.8125rem] font-medium text-white/90 cursor-pointer transition-colors"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    <span>{t('files.newFolder')}</span>
                  </button>

                  <div className="relative" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => setUploadMenuOpen((v) => !v)}
                      className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] px-3.5 h-8 text-[0.8125rem] font-medium text-white/90 cursor-pointer transition-colors"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>{t('files.upload')}</span>
                    </button>
                    {uploadMenuOpen && (
                      <div className="hublo-popover absolute right-0 mt-2 w-44 rounded-2xl p-1.5 z-30">
                        <button
                          type="button"
                          onClick={() => {
                            setUploadMenuOpen(false);
                            fileInputRef.current?.click();
                          }}
                          className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-[0.8125rem] text-white/90 hover:bg-white/10 cursor-pointer"
                        >
                          <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
                          {t('files.uploadFiles')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setUploadMenuOpen(false);
                            folderInputRef.current?.click();
                          }}
                          className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-[0.8125rem] text-white/90 hover:bg-white/10 cursor-pointer"
                        >
                          <FolderPlus className="h-3.5 w-3.5 text-[var(--accent)]" />
                          {t('files.uploadFolder')}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Search pill */}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-white/40" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t('files.searchPlaceholder')}
                      className="h-8 w-[140px] sm:w-[170px] rounded-full bg-[var(--surface-1)] border border-[var(--border)] focus:border-[var(--accent)] pl-8 pr-7 text-[0.8125rem] text-white placeholder:text-white/35 outline-none transition-colors"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-white/40 hover:text-white cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </>
              )}

              {view === 'trash' && trashItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setEmptyTrashConfirm(true)}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--danger-soft)] hover:bg-[var(--danger)]/25 border border-[var(--danger)]/30 px-3.5 h-8 text-[0.8125rem] font-medium text-[#ff847b] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('files.emptyTrashAction')}
                </button>
              )}

              {view !== 'trash' && (
                <>
                  {/* Grid / List segmented toggle */}
                  <div className="flex items-center rounded-full bg-[var(--surface-2)] border border-[var(--border)] p-0.5 h-8">
                    <button
                      type="button"
                      onClick={() => setViewMode('grid')}
                      aria-label="Grid view"
                      className={`flex h-7 w-8 items-center justify-center rounded-full transition-colors cursor-pointer ${
                        viewMode === 'grid' ? 'bg-[var(--accent)] text-white shadow-sm' : 'text-white/60 hover:text-white'
                      }`}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('list')}
                      aria-label="List view"
                      className={`flex h-7 w-8 items-center justify-center rounded-full transition-colors cursor-pointer ${
                        viewMode === 'list' ? 'bg-[var(--accent)] text-white shadow-sm' : 'text-white/60 hover:text-white'
                      }`}
                    >
                      <List className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Sort menu button */}
                  <div className="relative" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => setSortMenuOpen((v) => !v)}
                      title={t('files.sortBy')}
                      aria-label={t('files.sortBy')}
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[var(--border)] text-white/80 cursor-pointer"
                    >
                      <ArrowUpDown className="h-3.5 w-3.5" />
                    </button>
                    {sortMenuOpen && (
                      <div className="hublo-popover absolute right-0 mt-2 w-48 rounded-2xl p-1.5 z-30">
                        {(
                          [
                            ['name', t('files.sortName')],
                            ['size', t('files.sortSize')],
                            ['modified', t('files.sortModified')],
                            ['kind', t('files.sortKind')],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              if (sortKey === key) setSortAsc((a) => !a);
                              else {
                                setSortKey(key);
                                setSortAsc(true);
                              }
                              setSortMenuOpen(false);
                            }}
                            className={`w-full flex items-center justify-between rounded-xl px-3 py-2 text-[0.8125rem] cursor-pointer ${
                              sortKey === key ? 'bg-[var(--accent-soft)] text-white font-medium' : 'text-white/80 hover:bg-white/10'
                            }`}
                          >
                            <span>{label}</span>
                            {sortKey === key && <span className="text-[0.6875rem]">{sortAsc ? '↑' : '↓'}</span>}
                          </button>
                        ))}
                        <div className="my-1 border-t border-[var(--border)]" />
                        <button
                          type="button"
                          onClick={() => {
                            setShowHidden((v) => !v);
                            setSortMenuOpen(false);
                          }}
                          className="w-full flex items-center justify-between rounded-xl px-3 py-2 text-[0.8125rem] text-white/80 hover:bg-white/10 cursor-pointer"
                        >
                          <span>{t('files.showHidden')}</span>
                          <span className={`h-2 w-2 rounded-full ${showHidden ? 'bg-[var(--accent)]' : 'bg-white/20'}`} />
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Clipboard banner */}
          {clipboard && view === 'dir' && (
            <div className="mb-3 flex items-center justify-between gap-3 rounded-2xl bg-[var(--accent-soft)] border border-[var(--accent)]/35 px-4 py-2 text-[0.8125rem]">
              <span className="text-white/90">
                {t('files.clipboardReady', {
                  count: clipboard.paths.length,
                  mode: clipboard.mode === 'cut' ? t('files.clipboardCut') : t('files.clipboardCopy'),
                })}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePaste}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1 text-[0.78125rem] font-medium text-white cursor-pointer"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  {t('files.pasteHere', { count: clipboard.paths.length })}
                </button>
                <button
                  type="button"
                  onClick={() => setClipboard(null)}
                  className="rounded-full bg-white/10 hover:bg-white/20 px-3 py-1 text-[0.78125rem] text-white/80 cursor-pointer"
                >
                  {t('files.clearClipboard')}
                </button>
              </div>
            </div>
          )}

          {/* Content panel */}
          <div
            ref={contentRef}
            onMouseDown={handleCanvasMouseDown}
            onDragOver={(e) => {
              e.preventDefault();
              if (view === 'dir') setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={handleDrop}
            onContextMenu={(e) => {
              if (view !== 'dir') return;
              e.preventDefault();
              setContextMenu({ x: e.clientX, y: e.clientY, entry: null });
            }}
            className="relative flex-1 min-h-0 flex flex-col overflow-auto rounded-[28px] bg-[var(--surface-1)] border border-[var(--border)] p-4 sm:p-6 pb-28 sm:pb-28 select-none"
          >
            {/* Rubber-band selection box */}
            {rubberActive && (
              <div
                ref={rubberBoxRef}
                className="pointer-events-none absolute left-0 top-0 z-20 rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] will-change-transform"
                style={{ display: 'none' }}
              />
            )}

            {/* Drag-drop upload overlay */}
            {isDragOver && (
              <div className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-[22px] border-2 border-dashed border-[var(--accent)] bg-black/75 backdrop-blur-sm">
                <Upload className="h-10 w-10 text-[var(--accent)]" />
                <p className="mt-3 text-[1rem] font-semibold text-white">{t('files.dropToUpload')}</p>
              </div>
            )}

            {/* Trash View */}
            {view === 'trash' ? (
              trashItems.length === 0 ? (
                <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-[var(--text-3)]">
                  <Trash2 className="h-10 w-10 mb-3 opacity-40" />
                  <p className="text-[0.9375rem]">{t('files.emptyTrash')}</p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {trashItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 rounded-2xl bg-white/[0.03] hover:bg-white/[0.06] border border-[var(--border)] px-4 py-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {item.kind === 'dir' ? (
                          <FolderSvg size={32} className="shrink-0" />
                        ) : (
                          <FileTypeGlyph filename={item.name} size={32} className="shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="text-[0.875rem] font-medium text-white truncate">{item.name}</div>
                          <div className="text-[0.75rem] text-[var(--text-3)] truncate">
                            {item.originalPath} · {formatDate(item.deletedAt, lang)}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleRestoreTrash([item.id])}
                          className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3 py-1.5 text-[0.78125rem] font-medium text-white cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {t('files.restore')}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteTrash([item.id])}
                          className="rounded-full bg-[var(--danger-soft)] hover:bg-[var(--danger)]/30 px-3 py-1.5 text-[0.78125rem] font-medium text-[#ff847b] cursor-pointer"
                        >
                          {t('common.delete')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : isLoading ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(122px,1fr))] gap-5">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div key={i} className="flex flex-col items-center gap-2 animate-pulse">
                    <div className="h-16 w-16 rounded-2xl bg-white/[0.06]" />
                    <div className="h-3.5 w-20 rounded bg-white/[0.06]" />
                    <div className="h-3 w-12 rounded bg-white/[0.04]" />
                  </div>
                ))}
              </div>
            ) : entries.length === 0 ? (
              <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-[var(--text-3)]">
                <FolderSvg size={54} className="opacity-35 mb-3" />
                <p className="text-[0.9375rem]">
                  {searchQuery.trim() ? t('files.noResults') : t('files.emptyFolder')}
                </p>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(124px,1fr))] gap-x-4 gap-y-6">
                {entries.map((entry, idx) => {
                  const selected = selectedPaths.has(entry.path);
                  const isRenaming = renamingPath === entry.path;
                  const thumbUrl = entry.hasThumbnail ? getFileThumbnailUrl(entry.path, 256) : null;
                  const isVid = isPreviewableVideo(entry.name, entry.mime);

                  return (
                    <div
                      key={entry.path}
                      data-file-item="true"
                      ref={(el) => {
                        if (el) itemRefs.current.set(entry.path, el);
                        else itemRefs.current.delete(entry.path);
                      }}
                      onClick={(e) => handleItemClick(e, entry, idx)}
                      onDoubleClick={() => handleOpenEntry(entry)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!selectedPaths.has(entry.path)) {
                          setSelectedPaths(new Set([entry.path]));
                        }
                        setContextMenu({ x: e.clientX, y: e.clientY, entry });
                      }}
                      className={`group flex flex-col items-center rounded-2xl p-2.5 transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[var(--accent-soft)] ring-2 ring-[var(--accent)]'
                          : 'hover:bg-white/[0.05]'
                      }`}
                    >
                      {/* Icon / Thumbnail */}
                      <div className="relative h-16 w-16 flex items-center justify-center">
                        {entry.kind === 'dir' ? (
                          <FolderSvg size={64} className="drop-shadow-[0_6px_14px_rgba(0,0,0,0.4)]" />
                        ) : thumbUrl ? (
                          <div className="relative h-14 w-16 rounded-xl overflow-hidden bg-black/40 border border-white/15 shadow-[0_6px_16px_rgba(0,0,0,0.45)]">
                            <img
                              src={thumbUrl}
                              alt={entry.name}
                              loading="lazy"
                              decoding="async"
                              draggable={false}
                              className="h-full w-full object-cover"
                            />
                            {isVid && (
                              <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                                <div className="flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-black shadow">
                                  <Play className="h-3 w-3 fill-current ml-0.5" />
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <FileTypeGlyph
                            filename={entry.name}
                            mime={entry.mime}
                            size={60}
                            className="drop-shadow-[0_6px_14px_rgba(0,0,0,0.4)]"
                          />
                        )}
                      </div>

                      {/* Label / Inline rename */}
                      {isRenaming ? (
                        <input
                          type="text"
                          autoFocus
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitRename();
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              setRenamingPath(null);
                            }
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="mt-2 w-full rounded-lg bg-black/70 border border-[var(--accent)] px-2 py-0.5 text-center text-[0.8125rem] text-white outline-none"
                        />
                      ) : (
                        <div className="mt-2 text-[0.84375rem] font-medium text-white/92 text-center leading-snug line-clamp-2 break-words w-full">
                          {entry.name}
                        </div>
                      )}

                      <div className="mt-0.5 text-[0.75rem] text-[var(--text-3)] tabular-nums">
                        {entry.kind === 'dir' ? t('files.folder') : formatBytes(entry.size)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* List view */
              <div className="w-full">
                <div className="grid grid-cols-[minmax(0,1fr)_90px] sm:grid-cols-[minmax(0,1fr)_90px_150px] md:grid-cols-[minmax(0,1fr)_90px_150px_80px] gap-3 px-3 py-2 text-[0.75rem] font-medium text-[var(--text-3)] border-b border-[var(--border)]">
                  <span>{t('files.name')}</span>
                  <span className="text-right">{t('files.size')}</span>
                  <span className="hidden sm:block text-right">{t('files.modified')}</span>
                  <span className="hidden md:block text-right">{t('files.kind')}</span>
                </div>
                <div className="divide-y divide-white/[0.04]">
                  {entries.map((entry, idx) => {
                    const selected = selectedPaths.has(entry.path);
                    const isRenaming = renamingPath === entry.path;
                    const ext = getExtension(entry.name);
                    return (
                      <div
                        key={entry.path}
                        data-file-item="true"
                        ref={(el) => {
                          if (el) itemRefs.current.set(entry.path, el);
                          else itemRefs.current.delete(entry.path);
                        }}
                        onClick={(e) => handleItemClick(e, entry, idx)}
                        onDoubleClick={() => handleOpenEntry(entry)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!selectedPaths.has(entry.path)) setSelectedPaths(new Set([entry.path]));
                          setContextMenu({ x: e.clientX, y: e.clientY, entry });
                        }}
                        className={`grid grid-cols-[minmax(0,1fr)_90px] sm:grid-cols-[minmax(0,1fr)_90px_150px] md:grid-cols-[minmax(0,1fr)_90px_150px_80px] gap-3 items-center px-3 py-2.5 rounded-xl transition-colors cursor-pointer ${
                          selected ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : 'hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {entry.kind === 'dir' ? (
                            <FolderSvg size={26} className="shrink-0" />
                          ) : (
                            <FileTypeGlyph filename={entry.name} mime={entry.mime} size={26} className="shrink-0" />
                          )}
                          {isRenaming ? (
                            <input
                              type="text"
                              autoFocus
                              value={renameValue}
                              onChange={(e) => setRenameValue(e.target.value)}
                              onBlur={commitRename}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitRename();
                                if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  setRenamingPath(null);
                                }
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="rounded-lg bg-black/70 border border-[var(--accent)] px-2 py-0.5 text-[0.84375rem] text-white outline-none"
                            />
                          ) : (
                            <span className="text-[0.875rem] text-white/92 truncate">{entry.name}</span>
                          )}
                        </div>
                        <span className="text-right text-[0.8125rem] text-[var(--text-2)] tabular-nums">
                          {entry.kind === 'dir' ? '—' : formatBytes(entry.size)}
                        </span>
                        <span className="hidden sm:block text-right text-[0.78125rem] text-[var(--text-3)] tabular-nums">
                          {formatDate(entry.modified, lang)}
                        </span>
                        <span className="hidden md:block text-right text-[0.78125rem] text-[var(--text-3)] uppercase">
                          {entry.kind === 'dir' ? t('files.folder') : ext || 'File'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Bottom-right item counter */}
            <div className="mt-auto flex justify-end pt-6 pointer-events-none">
              <span className="text-[0.78125rem] text-[var(--text-2)] tabular-nums">
                {selectedPaths.size > 0
                  ? `${t('files.selectedCount', { count: selectedPaths.size })} · `
                  : ''}
                {t('files.itemsCount', { count: view === 'trash' ? trashItems.length : entries.length })}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Right-click Glass Context Menu */}
      {contextMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 220),
            top: Math.min(contextMenu.y, window.innerHeight - 280),
          }}
          className="hublo-popover fixed z-50 w-52 rounded-2xl p-1.5 text-[0.84375rem] text-white/90"
        >
          {contextMenu.entry ? (
            <>
              <CtxItem
                icon={<FolderIcon className="h-3.5 w-3.5" />}
                label={t('common.open')}
                onClick={() => {
                  const target = contextMenu.entry!;
                  setContextMenu(null);
                  handleOpenEntry(target);
                }}
              />
              <CtxItem
                icon={<Download className="h-3.5 w-3.5" />}
                label={selectedPaths.size > 1 ? t('files.downloadZip') : t('common.download')}
                onClick={() => {
                  const list = selectedPaths.size > 0 ? [...selectedPaths] : [contextMenu.entry!.path];
                  setContextMenu(null);
                  handleDownload(list);
                }}
              />
              <div className="my-1 border-t border-[var(--border)]" />
              <CtxItem
                icon={<Scissors className="h-3.5 w-3.5" />}
                label={t('common.cut')}
                onClick={() => {
                  const list = selectedPaths.size > 0 ? [...selectedPaths] : [contextMenu.entry!.path];
                  setClipboard({ mode: 'cut', paths: list });
                  setContextMenu(null);
                }}
              />
              <CtxItem
                icon={<Copy className="h-3.5 w-3.5" />}
                label={t('common.copy')}
                onClick={() => {
                  const list = selectedPaths.size > 0 ? [...selectedPaths] : [contextMenu.entry!.path];
                  setClipboard({ mode: 'copy', paths: list });
                  setContextMenu(null);
                }}
              />
              <CtxItem
                icon={<FolderPlus className="h-3.5 w-3.5" />}
                label={t('common.rename')}
                onClick={() => {
                  const entry = contextMenu.entry!;
                  setRenamingPath(entry.path);
                  setRenameValue(entry.name);
                  setContextMenu(null);
                }}
              />
              {contextMenu.entry.kind === 'dir' && (
                <CtxItem
                  icon={<Star className="h-3.5 w-3.5" />}
                  label={
                    favorites.includes(contextMenu.entry.path)
                      ? t('files.removeFavorite')
                      : t('files.addFavorite')
                  }
                  onClick={() => {
                    const p = contextMenu.entry!.path;
                    setContextMenu(null);
                    toggleFavorite(p);
                  }}
                />
              )}
              <div className="my-1 border-t border-[var(--border)]" />
              <CtxItem
                danger
                icon={<Trash2 className="h-3.5 w-3.5" />}
                label={t('files.moveToTrash')}
                onClick={() => {
                  const list = selectedPaths.size > 0 ? [...selectedPaths] : [contextMenu.entry!.path];
                  setContextMenu(null);
                  handleTrashSelected(list);
                }}
              />
            </>
          ) : (
            <>
              <CtxItem
                icon={<FolderPlus className="h-3.5 w-3.5" />}
                label={t('files.newFolderTitle')}
                onClick={() => {
                  setContextMenu(null);
                  setNewFolderOpen(true);
                }}
              />
              <CtxItem
                icon={<Upload className="h-3.5 w-3.5" />}
                label={t('files.uploadFiles')}
                onClick={() => {
                  setContextMenu(null);
                  fileInputRef.current?.click();
                }}
              />
              {clipboard && (
                <CtxItem
                  icon={<ClipboardPaste className="h-3.5 w-3.5" />}
                  label={t('files.pasteHere', { count: clipboard.paths.length })}
                  onClick={() => {
                    setContextMenu(null);
                    handlePaste();
                  }}
                />
              )}
            </>
          )}
        </div>
      )}

      {/* New folder dialog */}
      {newFolderOpen && (
        <DialogFrame
          onClose={() => setNewFolderOpen(false)}
          maxWidthClass="max-w-[400px]"
          zIndexClass="z-[60]"
          ariaLabel={t('files.newFolderTitle')}
        >
          <form onSubmit={handleCreateFolder} className="p-6">
            <h3 className="text-[1.125rem] font-semibold text-white">{t('files.newFolderTitle')}</h3>
            <input
              type="text"
              autoFocus
              required
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder={t('files.newFolderPlaceholder')}
              className="mt-4 w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2.5 text-[0.90625rem] text-white outline-none"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewFolderOpen(false)}
                className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-4 py-2 text-[0.84375rem] text-white/85 cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="rounded-full bg-[var(--accent)] hover:brightness-110 px-5 py-2 text-[0.84375rem] font-medium text-white cursor-pointer"
              >
                {t('common.create')}
              </button>
            </div>
          </form>
        </DialogFrame>
      )}

      {/* File Preview Dialog */}
      {previewEntry && (
        <FilePreviewDialog
          entry={previewEntry}
          onClose={() => setPreviewEntry(null)}
          onSaved={invalidateFiles}
        />
      )}

      {/* Empty Trash Confirm */}
      <ConfirmDialog
        open={emptyTrashConfirm}
        title={t('files.emptyTrashAction')}
        description={t('files.emptyTrashConfirm')}
        confirmLabel={t('files.emptyTrashAction')}
        danger
        onCancel={() => setEmptyTrashConfirm(false)}
        onConfirm={() => handleDeleteTrash()}
      />
    </WindowFrame>
  );
};

const SidebarRow: React.FC<{
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  badge?: number;
}> = ({ active, onClick, icon, label, badge }) => (
  <button
    type="button"
    onClick={onClick}
    className={`w-full flex items-center justify-between gap-2 rounded-[10px] px-2.5 h-9 text-[0.84375rem] transition-colors cursor-pointer ${
      active
        ? 'bg-[var(--surface-3)] text-white font-medium border border-white/[0.08]'
        : 'text-white/75 hover:bg-white/[0.06] hover:text-white border border-transparent'
    }`}
  >
    <span className="flex items-center gap-2.5 min-w-0">
      <span className="shrink-0 flex items-center justify-center w-5 h-5">{icon}</span>
      <span className="truncate">{label}</span>
    </span>
    {badge !== undefined && (
      <span className="rounded-full bg-white/10 px-2 py-0.5 text-[0.6875rem] text-white/75 tabular-nums">
        {badge}
      </span>
    )}
  </button>
);

const CtxItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}> = ({ icon, label, onClick, danger }) => (
  <button
    type="button"
    onClick={onClick}
    className={`w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
      danger ? 'text-[#ff7b72] hover:bg-[var(--danger-soft)]' : 'text-white/90 hover:bg-white/10'
    }`}
  >
    {icon}
    <span>{label}</span>
  </button>
);
