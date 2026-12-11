import React, { useEffect, useState } from 'react';
import { m } from 'framer-motion';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  DockAppsIcon,
  DockFilesIcon,
  DockHomeIcon,
  DockSettingsIcon,
  DockTerminalIcon,
  DockUsageIcon,
} from '../icons/HubloIcons';
import { preloadWindow } from '../../routes/lazyWindows';
import { TranslationKey, useI18n } from '../../i18n';
import { useModalOpen } from './windowLayers';

type DockItem = {
  id: string;
  labelKey: TranslationKey;
  to: string;
  match: (pathname: string) => boolean;
  Icon: React.FC<{ size?: number; className?: string }>;
};

const DOCK_ITEMS: DockItem[] = [
  {
    id: 'home',
    labelKey: 'dock.home',
    to: '/',
    match: (p) => p === '/',
    Icon: DockHomeIcon,
  },
  {
    id: 'files',
    labelKey: 'dock.files',
    to: '/files',
    match: (p) => p.startsWith('/files'),
    Icon: DockFilesIcon,
  },
  {
    id: 'apps',
    labelKey: 'dock.apps',
    to: '/apps',
    match: (p) => p.startsWith('/apps'),
    Icon: DockAppsIcon,
  },
  {
    id: 'terminal',
    labelKey: 'dock.terminal',
    to: '/terminal',
    match: (p) => p.startsWith('/terminal'),
    Icon: DockTerminalIcon,
  },
  {
    id: 'settings',
    labelKey: 'dock.settings',
    to: '/settings',
    match: (p) => p.startsWith('/settings'),
    Icon: DockSettingsIcon,
  },
  {
    id: 'usage',
    labelKey: 'dock.liveUsage',
    to: '/live-usage',
    match: (p) => p.startsWith('/live-usage'),
    Icon: DockUsageIcon,
  },
];

export const Dock: React.FC = () => {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { t } = useI18n();
  const windowOpen = pathname !== '/';
  const [peeking, setPeeking] = useState(false);
  const hidden = windowOpen && !peeking;
  const modalOpen = useModalOpen();
  const [hovered, setHovered] = useState<HTMLButtonElement | null>(null);
  const [focused, setFocused] = useState<HTMLButtonElement | null>(null);
  const [tooltipX, setTooltipX] = useState(0);
  const anchor = focused ?? hovered;
  // The dock slides away on navigation, and touch never sends the matching mouseleave.
  useEffect(() => {
    setPeeking(false);
    setHovered(null);
    setFocused(null);
  }, [pathname]);

  useEffect(() => {
    if (!anchor) return;
    const scroller = anchor.closest('.hublo-dock');
    const update = () => {
      const button = anchor.getBoundingClientRect();
      const dock = scroller?.getBoundingClientRect();
      if (!dock) return;
      const center = (Math.min(button.right, dock.right) + Math.max(button.left, dock.left)) / 2;
      setTooltipX(Math.max(76, Math.min(window.innerWidth - 76, center)) - dock.left);
    };
    update();
    scroller?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      scroller?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [anchor]);

  return (
    <>
      {hidden && !modalOpen && (
        <div
          aria-hidden="true"
          className="fixed bottom-0 left-1/2 -translate-x-1/2 z-40 h-3 w-[min(520px,100vw)]"
          onMouseEnter={() => setPeeking(true)}
        />
      )}
      <m.nav
        aria-label="Dock"
        aria-hidden={hidden || modalOpen}
        inert={hidden || modalOpen}
        initial={false}
        animate={
          // Hidden dock leaves the compositor entirely instead of keeping its blur layer alive offscreen.
          hidden
            ? { y: 140, opacity: 0, transitionEnd: { visibility: 'hidden' } }
            : { y: 0, opacity: 1, visibility: 'visible' }
        }
        transition={{ type: 'spring', stiffness: 380, damping: 36 }}
        onMouseLeave={() => windowOpen && !focused && setPeeking(false)}
        className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-24px)] ${hidden || modalOpen ? 'pointer-events-none' : ''}`}
      >
        <div className="hublo-dock flex items-center gap-2 sm:gap-2.5 px-2.5 py-2 rounded-[22px] overflow-x-auto no-scrollbar">
          {DOCK_ITEMS.map(({ id, labelKey, to, match, Icon }) => {
            const active = match(pathname);
            const label = t(labelKey);
            return (
              <div key={id} className="relative group flex flex-col items-center shrink-0">
                <m.button
                  type="button"
                  whileHover={{ scale: 1.12, y: -4 }}
                  whileTap={{ scale: 0.95 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 24 }}
                  onClick={() => navigate(to)}
                  onMouseEnter={(e) => {
                    preloadWindow(to.split('/')[1]);
                    setHovered(e.currentTarget);
                  }}
                  onMouseLeave={() => setHovered(null)}
                  onFocus={(e) => {
                    preloadWindow(to.split('/')[1]);
                    if (e.currentTarget.matches(':focus-visible')) setFocused(e.currentTarget);
                  }}
                  onBlur={(e) => {
                    setFocused(null);
                    if (windowOpen && !e.currentTarget.closest('nav')?.matches(':hover') &&
                      !e.currentTarget.closest('nav')?.contains(e.relatedTarget)) setPeeking(false);
                  }}
                  aria-label={label}
                  aria-current={active ? 'page' : undefined}
                  className="relative flex items-center justify-center rounded-[15px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <Icon className="w-[44px] h-[44px] sm:w-[54px] sm:h-[54px] drop-shadow-[0_6px_14px_rgba(0,0,0,0.42)]" />
                </m.button>

                {/* Active indicator bar */}
                <div className="h-[4px] mt-1 flex items-center justify-center">
                  {active && (
                    <m.span
                      initial={{ opacity: 0, scaleX: 0.4 }}
                      animate={{ opacity: 1, scaleX: 1 }}
                      transition={{ duration: 0.2 }}
                      className="block h-[3px] w-4 rounded-full bg-white/90 shadow-[0_0_8px_rgba(255,255,255,0.65)]"
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {!hidden && !modalOpen && anchor && (
          <div
            role="tooltip"
            style={{ left: tooltipX }}
            className="pointer-events-none absolute bottom-full mb-2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/80 px-2.5 py-1 text-[0.6875rem] font-medium text-white/95 border border-white/10 shadow-lg hidden sm:block"
          >
            {anchor.getAttribute('aria-label')}
          </div>
        )}
      </m.nav>
    </>
  );
};
