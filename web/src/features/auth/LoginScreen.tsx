import React, { useEffect, useRef, useState } from 'react';
import { m } from 'framer-motion';
import { Lock, User as UserIcon } from 'lucide-react';
import { api, demoInfo } from '../../api/client';
import { ApiError, User, Wallpaper } from '../../api/types';
import { HubloLogo } from '../../components/icons/HubloIcons';
import { WallpaperBackdrop } from '../../components/ui/WallpaperBackdrop';
import { useI18n } from '../../i18n';

export const LoginScreen: React.FC<{
  wallpaper?: Wallpaper | null;
  onSuccess: (user: User) => void;
}> = ({ wallpaper, onSuccess }) => {
  const { t } = useI18n();
  const [username, setUsername] = useState(() => demoInfo()?.username ?? '');
  const [password, setPassword] = useState(() => demoInfo()?.password ?? '');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // The public demo has no real account, so nobody should be asked for a password.
  const autoLoginTried = useRef(false);
  useEffect(() => {
    const demo = demoInfo();
    if (!demo || autoLoginTried.current) return;
    autoLoginTried.current = true;
    api.login(demo.username, demo.password).then(onSuccess).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setError(null);
    setSubmitting(true);
    try {
      const user = await api.login(username.trim(), password);
      onSuccess(user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(t('auth.rateLimited'));
      } else {
        setError(t('auth.invalidCredentials'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative min-h-dvh w-full flex items-center justify-center p-4">
      <WallpaperBackdrop wallpaper={wallpaper} dimmed />
      <m.div
        initial={{ opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 300, damping: 28 }}
        className="hublo-dialog relative z-10 w-full max-w-[400px] rounded-[30px] p-7 sm:p-8"
      >
        <div className="flex flex-col items-center text-center">
          <HubloLogo size={54} className="drop-shadow-[0_12px_30px_rgba(0,0,0,0.45)]" />
          <h1 className="mt-4 text-[1.5rem] font-semibold tracking-tight text-white">
            {t('auth.welcomeBack')}
          </h1>
          <p className="mt-1.5 text-[0.875rem] text-[var(--text-2)]">{t('auth.subtitle')}</p>
        </div>

        <form onSubmit={handleSubmit} className="mt-7 space-y-4">
          <div>
            <label htmlFor="login-username" className="block text-[0.78125rem] font-medium text-[var(--text-2)] mb-1.5 ml-1">
              {t('auth.username')}
            </label>
            <div className="relative">
              <UserIcon className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-3)]" />
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                autoFocus
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] pl-10 pr-4 py-2.5 text-[0.90625rem] text-white placeholder:text-[var(--text-3)] outline-none transition-colors"
                placeholder="emre"
              />
            </div>
          </div>

          <div>
            <label htmlFor="login-password" className="block text-[0.78125rem] font-medium text-[var(--text-2)] mb-1.5 ml-1">
              {t('auth.password')}
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-3)]" />
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] pl-10 pr-4 py-2.5 text-[0.90625rem] text-white placeholder:text-[var(--text-3)] outline-none transition-colors"
                placeholder="••••••••"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-2xl bg-[var(--danger-soft)] border border-[var(--danger)]/30 px-3.5 py-2.5 text-[0.8125rem] text-[#ff8980]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full mt-2 rounded-full bg-[var(--accent)] hover:brightness-110 active:scale-[0.99] py-3 text-[0.9375rem] font-semibold text-white shadow-[0_8px_24px_rgba(var(--accent-rgb),0.35)] transition-all cursor-pointer disabled:opacity-50"
          >
            {submitting ? t('auth.signingIn') : t('auth.signIn')}
          </button>
        </form>
      </m.div>
    </div>
  );
};
