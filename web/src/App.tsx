import React, { Suspense, lazy, useCallback, useEffect, useMemo } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, LazyMotion, MotionConfig, domAnimation } from 'framer-motion';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, demoInfo, hasSessionKey, setUnauthorizedHandler } from './api/client';
import { ApiError, Settings, User, Wallpaper } from './api/types';
import { DemoBadge } from './components/ui/DemoBadge';
import { Dock } from './components/ui/Dock';
import { ToastProvider } from './components/ui/ToastProvider';
import { WallpaperBackdrop } from './components/ui/WallpaperBackdrop';
import { LoginScreen } from './features/auth/LoginScreen';
import { DesktopView } from './features/desktop/DesktopView';
import { UsageProvider } from './hooks/useUsageStream';
import { I18nContext, Language, translate } from './i18n';
import { hexToRgb, shiftColor } from './lib/format';
import {
  AppsWindow,
  FilesWindow,
  LiveUsageDialog,
  SettingsWindow,
  TerminalWindow,
  preloadAllWindowsWhenIdle,
} from './routes/lazyWindows';

const OnboardingScreen = lazy(() =>
  import('./features/auth/OnboardingScreen').then((m) => ({ default: m.OnboardingScreen })),
);

const DEFAULT_SETTINGS: Settings = {
  language: 'tr',
  wallpaper: 'forest',
  widgets: ['cpu', 'memory', 'storage', 'network'],
  fontScale: 1,
  highContrast: false,
  temperatureUnit: 'c',
  appIconSize: 'medium',
  appSpacing: 'normal',
};

function applyThemeTokens(settings: Settings, activeWallpaper?: Wallpaper | null) {
  const root = document.documentElement;
  const accent = activeWallpaper?.accent || '#5fbf3a';
  const [r, g, b] = hexToRgb(accent);
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
  root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.18)`);
  root.style.setProperty('--accent-strong', shiftColor(accent, 22));
  root.style.setProperty('--accent-deep', shiftColor(accent, -34));
  root.style.fontSize = `${16 * (settings.fontScale || 1)}px`;
  root.classList.toggle('high-contrast', Boolean(settings.highContrast));
  root.lang = settings.language || 'tr';
}

export const App: React.FC = () => {
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();

  // 1. Setup status
  const { data: setupStatus, isLoading: loadingSetup } = useQuery({
    queryKey: ['setup-status'],
    queryFn: api.setupStatus,
    retry: 1,
  });

  // 2. Current user
  const checkSession = setupStatus?.needsSetup !== true && hasSessionKey();
  const {
    data: user,
    isPending: mePending,
    failureCount: meFailures,
    isError: meError,
    error: meErrObj,
  } = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
    // Runs alongside setup-status instead of after it: one round trip less before first paint.
    enabled: checkSession,
    // Only a 4xx says something about the session. A restarting server or a dropped connection
    // says nothing, so keep asking instead of showing the login screen to a signed-in user.
    retry: (_count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500),
    retryDelay: (attempt) => Math.min(500 * 2 ** attempt, 5000),
    networkMode: 'always',
    staleTime: Infinity,
  });

  const authenticated = Boolean(user) && !meError;

  useEffect(() => {
    if (authenticated) preloadAllWindowsWhenIdle();
  }, [authenticated]);

  // Global 401 redirect handler
  const handleUnauthorized = useCallback(() => {
    // The key is gone, so refetching /auth/me could only answer 401 again.
    qc.setQueryData(['me'], null);
  }, [qc]);

  useEffect(() => {
    setUnauthorizedHandler(handleUnauthorized);
    return () => setUnauthorizedHandler(null);
  }, [handleUnauthorized]);

  // 3. Wallpapers (available unauthenticated too for login/onboarding)
  const { data: wallpapers = [] } = useQuery({
    queryKey: ['wallpapers'],
    queryFn: api.wallpapers,
    enabled: authenticated,
    retry: false,
  });

  // 4. Settings (authenticated)
  const { data: fetchedSettings } = useQuery({
    queryKey: ['settings'],
    queryFn: api.settings,
    enabled: authenticated,
  });

  // Docker's first stats sample is slow, so warm the cache in the background. The live usage
  // window then opens with data already in place.
  useEffect(() => {
    if (!authenticated) return;
    void qc.prefetchQuery({ queryKey: ['docker-stats'], queryFn: api.dockerStats });
    void qc.prefetchQuery({ queryKey: ['apps'], queryFn: api.apps });
  }, [authenticated, qc]);

  const demoLanguage = demoInfo()?.language;
  const fallbackSettings = useMemo(
    () => (demoLanguage ? { ...DEFAULT_SETTINGS, language: demoLanguage } : DEFAULT_SETTINGS),
    [demoLanguage],
  );
  const settings = fetchedSettings ?? fallbackSettings;

  // Signed out, only the public setup-status endpoint knows the active wallpaper.
  const activeWallpaper = useMemo(
    () =>
      wallpapers.find((w) => w.id === settings.wallpaper) ??
      setupStatus?.wallpaper ??
      wallpapers[0] ??
      null,
    [wallpapers, settings.wallpaper, setupStatus?.wallpaper],
  );

  useEffect(() => {
    applyThemeTokens(settings, activeWallpaper);
  }, [settings, activeWallpaper]);

  const lang: Language = settings.language === 'en' ? 'en' : 'tr';
  const i18nValue = useMemo(
    () => ({
      lang,
      t: (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
        translate(lang, key, params),
    }),
    [lang],
  );

  const handleAuthSuccess = (nextUser: User) => {
    qc.setQueryData(['me'], nextUser);
    qc.invalidateQueries({ queryKey: ['settings'] });
    qc.invalidateQueries({ queryKey: ['system-info'] });
    qc.invalidateQueries({ queryKey: ['apps'] });
    qc.invalidateQueries({ queryKey: ['wallpapers'] });
    navigate('/', { replace: true });
  };

  const handleOnboardingComplete = (nextUser: User, chosenLang: Language) => {
    qc.setQueryData(['setup-status'], (prev: { wallpaper?: Wallpaper | null } | undefined) => ({ needsSetup: false, setupCodeRequired: false, wallpaper: prev?.wallpaper ?? null }));
    qc.setQueryData(['settings'], { ...DEFAULT_SETTINGS, language: chosenLang });
    handleAuthSuccess(nextUser);
  };

  const handleLoggedOut = useCallback(() => {
    // Keep the wallpaper in use for the login screen: clearing the cache dropped it, and the
    // wallpaper list cannot be fetched again once signed out.
    const wallpaper = activeWallpaper;
    qc.clear();
    qc.setQueryData(['setup-status'], { needsSetup: false, setupCodeRequired: false, wallpaper });
    qc.invalidateQueries({ queryKey: ['wallpapers'] });
    navigate('/', { replace: true });
  }, [qc, navigate, activeWallpaper]);

  const hasActiveWindow = location.pathname !== '/';

  // Initial loading splash
  if (loadingSetup || (checkSession && mePending)) {
    return (
      <div className="min-h-dvh w-full flex items-center justify-center bg-[#08090c]">
        <WallpaperBackdrop wallpaper={activeWallpaper} dimmed />
        <div className="relative z-10 h-9 w-9 rounded-full border-2 border-white/15 border-t-[var(--accent)] animate-spin" />
        {meFailures >= 2 && (
          <p role="status" className="absolute z-10 mt-24 text-[0.8125rem] text-white/70">
            {translate(lang, 'auth.reconnecting')}
          </p>
        )}
      </div>
    );
  }

  // First-time onboarding
  if (setupStatus?.needsSetup) {
    return (
      <LazyMotion features={domAnimation} strict>
    <MotionConfig reducedMotion="user">
        <Suspense fallback={null}>
          <OnboardingScreen wallpaper={activeWallpaper} codeRequired={setupStatus.setupCodeRequired} onComplete={handleOnboardingComplete} />
        </Suspense>
      </MotionConfig>
    </LazyMotion>
    );
  }

  // Unauthenticated -> Login
  const isUnauth = !user || (meErrObj instanceof ApiError && meErrObj.status === 401);
  if (isUnauth) {
    return (
      <LazyMotion features={domAnimation} strict>
    <MotionConfig reducedMotion="user">
        <I18nContext.Provider value={i18nValue}>
          <LoginScreen wallpaper={activeWallpaper} onSuccess={handleAuthSuccess} />
          {import.meta.env.VITE_MOCK === '1' && <DemoBadge />}
        </I18nContext.Provider>
      </MotionConfig>
    </LazyMotion>
    );
  }

  return (
    <LazyMotion features={domAnimation} strict>
    <MotionConfig reducedMotion="user">
      <I18nContext.Provider value={i18nValue}>
        <ToastProvider>
          <UsageProvider enabled={authenticated}>
            <div className="relative min-h-dvh w-full overflow-x-hidden">
              <WallpaperBackdrop wallpaper={activeWallpaper} dimmed={hasActiveWindow} />

              {/* Persistent Desktop Layer */}
              <DesktopView user={user} settings={settings} hasActiveWindow={hasActiveWindow} />

              {/* Route-driven Floating Windows & Dialogs */}
              <Suspense fallback={null}>
              <AnimatePresence>
                <Routes location={location} key={location.pathname.split('/')[1] || 'home'}>
                  <Route path="/" element={null} />
                  <Route path="/files/*" element={<FilesWindow />} />
                  <Route path="/files" element={<FilesWindow />} />
                  <Route
                    path="/settings"
                    element={
                      <SettingsWindow
                        user={user}
                        settings={settings}
                        wallpapers={wallpapers}
                        onLoggedOut={handleLoggedOut}
                      />
                    }
                  />
                  <Route
                    path="/settings/:section"
                    element={
                      <SettingsWindow
                        user={user}
                        settings={settings}
                        wallpapers={wallpapers}
                        onLoggedOut={handleLoggedOut}
                      />
                    }
                  />
                  <Route path="/apps" element={<AppsWindow />} />
                  <Route path="/terminal" element={<TerminalWindow />} />
                  <Route path="/live-usage" element={<LiveUsageDialog />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </AnimatePresence>
              </Suspense>

              {import.meta.env.VITE_MOCK === '1' && <DemoBadge />}

              {/* Floating Bottom Dock */}
              <Dock />
            </div>
          </UsageProvider>
        </ToastProvider>
      </I18nContext.Provider>
    </MotionConfig>
    </LazyMotion>
  );
};

export default App;
