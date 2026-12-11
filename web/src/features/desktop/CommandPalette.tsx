import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m, useIsPresent } from 'framer-motion';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Play, RotateCw, Search, Square } from 'lucide-react';
import { api } from '../../api/client';
import { ApiError } from '../../api/types';
import { AppIconView } from '../../components/icons/AppIconView';
import { useToast } from '../../components/ui/toastContext';
import { useEscapeLayer, useFrameFocus, useModalOpen } from '../../components/ui/windowLayers';
import { TranslationKey, useI18n } from '../../i18n';

type Command = {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: React.ReactNode;
  /** Stopping or restarting a service needs a second Enter or click. */
  confirm?: boolean;
  run: () => void;
};

const PAGES: { to: string; labelKey: TranslationKey; keywords: string }[] = [
  { to: '/files', labelKey: 'dock.files', keywords: 'files dosyalar' },
  { to: '/apps', labelKey: 'dock.apps', keywords: 'apps uygulamalar' },
  { to: '/apps?tab=containers', labelKey: 'apps.tabContainers', keywords: 'containers docker konteyner' },
  { to: '/terminal', labelKey: 'dock.terminal', keywords: 'terminal shell' },
  { to: '/live-usage', labelKey: 'dock.liveUsage', keywords: 'usage cpu ram kullanım' },
  { to: '/settings', labelKey: 'dock.settings', keywords: 'settings ayarlar' },
];

const ACTIONS = {
  restart: { labelKey: 'palette.restart', keywords: 'restart yeniden başlat', Icon: RotateCw },
  stop: { labelKey: 'palette.stop', keywords: 'stop durdur', Icon: Square },
  start: { labelKey: 'palette.start', keywords: 'start başlat', Icon: Play },
} as const;

// Lets "yonetim" find "Yönetim" and "i" find "İ".
const fold = (value: string) =>
  value.toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/\p{M}/gu, '');

const isTextField = (el: Element) =>
  el.matches('input, textarea, select') || (el as HTMLElement).isContentEditable;

export const CommandPalette: React.FC = () => {
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  const { pathname } = useLocation();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const target = e.target instanceof Element ? e.target : document.body;
      // The terminal owns every key, including Ctrl+K.
      if (target.closest('.xterm')) return;
      const shortcut = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';
      const slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTextField(target);
      if (!shortcut && !slash) return;
      e.preventDefault();
      setOpen((v) => (shortcut ? !v : true));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const modalOpen = useModalOpen();
  const triggerContent = (
    <>
      <Search className="h-4 w-4 shrink-0 sm:h-3.5 sm:w-3.5" />
      <span className="hidden flex-1 truncate text-left sm:block">{t('palette.hint')}</span>
      <kbd className="hidden sm:inline rounded-md bg-white/10 px-1.5 text-[0.6875rem]">Ctrl K</kbd>
    </>
  );

  return (
    <>
      {pathname === '/' && (
        <>
          {/* On touch and short screens the trigger stays with the greeting, clear of the app icons. */}
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={t('palette.hint')}
            className="hublo-glass-card flex size-[44px] shrink-0 items-center justify-center rounded-full text-white opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 cursor-pointer sm:mt-6 sm:h-auto sm:w-[340px] sm:gap-2 sm:px-4 sm:py-2 sm:text-[0.8125rem] sm:opacity-55 lg:[@media(min-height:761px)]:hidden"
          >
            {triggerContent}
          </button>
          {/* Portaled: the animated header and desktop would otherwise become its containing block. */}
          {createPortal(
            <button
              type="button"
              inert={modalOpen}
              onClick={() => setOpen(true)}
              aria-label={t('palette.hint')}
              className="hublo-glass-card fixed bottom-[108px] left-1/2 -translate-x-1/2 z-30 hidden w-[340px] items-center gap-2 rounded-full px-4 py-2 text-[0.8125rem] text-white opacity-55 transition-opacity hover:opacity-100 focus-visible:opacity-100 cursor-pointer lg:[@media(min-height:761px)]:flex"
            >
              {triggerContent}
            </button>,
            document.body,
          )}
        </>
      )}
      <AnimatePresence>
        {open && <PaletteDialog key="palette" onClose={() => setOpen(false)} />}
      </AnimatePresence>
    </>
  );
};

const PaletteDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { pushToast } = useToast();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [armed, setArmed] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // False while the closing animation plays; the dialog must be inert by then.
  const isPresent = useIsPresent();

  const { data: apps = [] } = useQuery({ queryKey: ['apps'], queryFn: api.apps });
  const { data: containers = [], isError: dockerError } = useQuery({
    queryKey: ['docker-containers'],
    queryFn: api.dockerContainers,
    retry: false,
  });

  const frame = useFrameFocus(isPresent);
  useEscapeLayer(onClose, isPresent);

  const runContainer = async (id: string, name: string, action: keyof typeof ACTIONS) => {
    pushToast({ kind: 'info', title: t('palette.sent', { name }) });
    try {
      await api.dockerContainerAction(id, action);
      pushToast({ kind: 'success', title: t('palette.done', { name }) });
    } catch (error) {
      pushToast({ kind: 'error', title: error instanceof ApiError ? error.message : t('common.error') });
    } finally {
      qc.invalidateQueries({ queryKey: ['docker-containers'] });
      qc.invalidateQueries({ queryKey: ['docker-stats'] });
    }
  };

  const appCommands: Command[] = apps.map((app) => ({
    id: `app:${app.id}`,
    label: app.name,
    hint: t('common.open'),
    keywords: `${app.category ?? ''} ${app.description ?? ''}`,
    icon: <AppIconView icon={app.icon} name={app.name} size={26} />,
    run: () => window.open(app.url, '_blank', 'noopener,noreferrer'),
  }));

  const pageCommands: Command[] = PAGES.map((page) => ({
    id: `page:${page.to}`,
    label: t(page.labelKey),
    hint: t('palette.goTo'),
    keywords: page.keywords,
    icon: <ArrowRight className="h-4 w-4" />,
    run: () => navigate(page.to),
  }));

  const containerCommands: Command[] = (dockerError ? [] : containers).flatMap((c) => {
    const app = apps.find((a) => a.containerId === c.name);
    const actions: (keyof typeof ACTIONS)[] =
      c.state === 'running' || c.state === 'restarting' ? ['restart', 'stop'] : c.state === 'paused' ? ['restart'] : ['start'];
    return actions.map((action) => {
      const { labelKey, keywords, Icon } = ACTIONS[action];
      return {
        id: `${action}:${c.id}`,
        label: t(labelKey, { name: c.name }),
        hint: t('palette.container'),
        keywords: `${keywords} ${app?.name ?? ''}`,
        icon: <Icon className="h-4 w-4" />,
        confirm: action !== 'start',
        run: () => void runContainer(c.id, c.name, action),
      };
    });
  });

  // Container actions only show up once something is typed, to keep the first view short.
  const words = fold(query).split(/\s+/).filter(Boolean);
  const results =
    words.length === 0
      ? [...appCommands, ...pageCommands]
      : [...appCommands, ...pageCommands, ...containerCommands].filter((c) => {
          const haystack = fold(`${c.label} ${c.keywords}`);
          return words.every((w) => haystack.includes(w));
        });
  const index = Math.min(selected, Math.max(0, results.length - 1));

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const choose = (command: Command) => {
    if (!isPresent) return;
    if (command.confirm && armed !== command.id) {
      setArmed(command.id);
      return;
    }
    onClose();
    command.run();
  };

  const move = (step: number) => {
    if (results.length === 0) return;
    setSelected((index + step + results.length) % results.length);
    setArmed(null);
  };

  return createPortal(
    <m.div
      ref={frame}
      tabIndex={-1}
      inert={!isPresent}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className={`fixed inset-0 z-[70] flex items-start justify-center p-4 pt-[12dvh] bg-black/45 backdrop-blur-md ${
        isPresent ? '' : 'pointer-events-none'
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={t('palette.title')}
      onClick={onClose}
    >
      {/* Same movement as the Files window. */}
      <m.div
        initial={{ opacity: 0, y: 26, scale: 0.965 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 320, damping: 32, mass: 0.9 }}
        className="hublo-dialog w-full max-w-[560px] overflow-hidden rounded-[24px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-[var(--border)] px-5">
          <Search className="h-4 w-4 shrink-0 text-[var(--text-2)]" />
          <input
            autoFocus
            value={query}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[index] ? `palette-${results[index].id}` : undefined}
            placeholder={t('palette.placeholder')}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
              setArmed(null);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(e.key === 'ArrowDown' ? 1 : -1);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                // A held key must not confirm by itself.
                if (!e.repeat && results[index]) choose(results[index]);
              } else if (e.key === 'Tab') {
                e.preventDefault();
              }
            }}
            className="w-full bg-transparent py-4 text-[0.9375rem] text-white !outline-none"
          />
        </div>
        <div ref={listRef} id="palette-list" role="listbox" className="max-h-[52dvh] overflow-y-auto p-2">
          {results.length === 0 && (
            <div className="px-3 py-6 text-center text-[0.84375rem] text-[var(--text-2)]">{t('palette.empty')}</div>
          )}
          {results.map((command, i) => (
            <button
              key={command.id}
              id={`palette-${command.id}`}
              type="button"
              role="option"
              aria-selected={i === index}
              tabIndex={-1}
              // Keeps the focus in the input.
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => {
                if (i !== index) {
                  setSelected(i);
                  setArmed(null);
                }
              }}
              onClick={() => choose(command)}
              className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left cursor-pointer ${
                i === index ? 'bg-white/10' : ''
              }`}
            >
              <span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center text-white/70">
                {command.icon}
              </span>
              <span className="min-w-0 flex-1 truncate text-[0.875rem] text-white/92">{command.label}</span>
              {armed === command.id ? (
                <span className="shrink-0 text-[0.75rem] font-medium text-amber-300">{t('palette.confirm')}</span>
              ) : (
                <span className="shrink-0 text-[0.75rem] text-[var(--text-3)]">{command.hint}</span>
              )}
            </button>
          ))}
        </div>
      </m.div>
    </m.div>,
    document.body,
  );
};
