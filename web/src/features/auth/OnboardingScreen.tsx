import React, { useState } from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { ArrowLeft, ArrowRight, Check, Globe, Server, UserPlus } from 'lucide-react';
import { api } from '../../api/client';
import { ApiError, User, Wallpaper } from '../../api/types';
import { HubloLogo } from '../../components/icons/HubloIcons';
import { WallpaperBackdrop } from '../../components/ui/WallpaperBackdrop';
import { Language, translate } from '../../i18n';
import { turkishGenitive } from '../../lib/format';

export const OnboardingScreen: React.FC<{
  wallpaper?: Wallpaper | null;
  codeRequired: boolean;
  onComplete: (user: User, lang: Language) => void;
}> = ({ wallpaper, codeRequired, onComplete }) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [language, setLanguage] = useState<Language>('tr');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
    translate(language, key, params);

  const goStep2 = () => {
    setError(null);
    setStep(2);
  };

  const goStep3 = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!displayName.trim() || !username.trim()) return;
    if (password.length < 8) {
      setError(t('onboarding.passwordTooShort'));
      return;
    }
    if (password !== passwordConfirm) {
      setError(t('onboarding.passwordMismatch'));
      return;
    }
    if (!deviceName.trim()) {
      setDeviceName(language === 'tr' ? `${turkishGenitive(displayName)} Hublo'su` : `${displayName.trim()}'s Hublo`);
    }
    setStep(3);
  };

  const finish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceName.trim()) return;
    setError(null);
    setSubmitting(true);
    try {
      const user = await api.setup({
        language,
        displayName: displayName.trim(),
        username: username.trim().toLowerCase(),
        password,
        deviceName: deviceName.trim(),
        setupCode: codeRequired ? setupCode.trim() : undefined,
      });
      onComplete(user, language);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('common.error'));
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
        className="hublo-dialog relative z-10 w-full max-w-[460px] rounded-[32px] p-7 sm:p-8 overflow-hidden"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <HubloLogo size={34} />
            <span className="text-[1.0625rem] font-semibold tracking-tight text-white">Hublo</span>
          </div>
          <span className="text-[0.78125rem] font-medium text-[var(--text-2)] tabular-nums">
            {t('onboarding.step', { current: step, total: 3 })}
          </span>
        </div>

        {/* Step progress bar */}
        <div className="mt-5 flex gap-2">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-1 flex-1 rounded-full bg-white/10 overflow-hidden"
            >
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                style={{ width: i <= step ? '100%' : '0%' }}
              />
            </div>
          ))}
        </div>

        <AnimatePresence mode="wait">
          {step === 1 && (
            <m.div
              key="step-1"
              initial={{ opacity: 0, x: 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -18 }}
              transition={{ duration: 0.2 }}
              className="mt-7"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                <Globe className="h-5 w-5" />
              </div>
              <h1 className="mt-4 text-[1.5rem] font-semibold tracking-tight text-white">
                {t('onboarding.langTitle')}
              </h1>
              <p className="mt-1.5 text-[0.875rem] text-[var(--text-2)]">{t('onboarding.langDesc')}</p>

              <div className="mt-6 grid grid-cols-2 gap-3">
                {(
                  [
                    { id: 'tr', label: 'Türkçe', sub: 'Turkish' },
                    { id: 'en', label: 'English', sub: 'İngilizce' },
                  ] as const
                ).map((item) => {
                  const selected = language === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setLanguage(item.id)}
                      className={`flex flex-col items-start rounded-[20px] p-4 border text-left transition-all cursor-pointer ${
                        selected
                          ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-white'
                          : 'bg-[var(--surface-1)] border-[var(--border)] text-white/80 hover:bg-[var(--surface-2)]'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="text-[1rem] font-semibold">{item.label}</span>
                        {selected && <Check className="h-4 w-4 text-[var(--accent)]" />}
                      </div>
                      <span className="mt-0.5 text-[0.78125rem] text-[var(--text-2)]">{item.sub}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={goStep2}
                className="mt-7 w-full flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] hover:brightness-110 py-3 text-[0.9375rem] font-semibold text-white cursor-pointer transition-all"
              >
                {t('common.next')}
                <ArrowRight className="h-4 w-4" />
              </button>
            </m.div>
          )}

          {step === 2 && (
            <m.form
              key="step-2"
              onSubmit={goStep3}
              initial={{ opacity: 0, x: 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -18 }}
              transition={{ duration: 0.2 }}
              className="mt-7 space-y-4"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                <UserPlus className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-[1.5rem] font-semibold tracking-tight text-white">
                  {t('onboarding.accountTitle')}
                </h1>
                <p className="mt-1 text-[0.875rem] text-[var(--text-2)]">{t('onboarding.accountDesc')}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
                    {t('onboarding.displayName')}
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={displayName}
                    onChange={(e) => {
                      setDisplayName(e.target.value);
                      if (!username) {
                        setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''));
                      }
                    }}
                    placeholder={t('onboarding.displayNamePlaceholder')}
                    className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2.5 text-[0.875rem] text-white outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
                    {t('auth.username')}
                  </label>
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={t('onboarding.usernamePlaceholder')}
                    className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2.5 text-[0.875rem] text-white outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
                  {t('auth.password')}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2.5 text-[0.875rem] text-white outline-none"
                />
                <p className="mt-1 ml-2 text-[0.71875rem] text-[var(--text-3)]">{t('onboarding.passwordHint')}</p>
              </div>

              <div>
                <label className="block text-[0.75rem] text-[var(--text-2)] mb-1 ml-1">
                  {t('onboarding.passwordConfirm')}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={passwordConfirm}
                  onChange={(e) => setPasswordConfirm(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-2.5 text-[0.875rem] text-white outline-none"
                />
              </div>

              {error && (
                <div className="rounded-2xl bg-[var(--danger-soft)] border border-[var(--danger)]/30 px-3.5 py-2 text-[0.8125rem] text-[#ff8980]">
                  {error}
                </div>
              )}

              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-4 py-2.5 text-[0.875rem] font-medium text-white/90 cursor-pointer"
                >
                  <ArrowLeft className="h-4 w-4" />
                  {t('common.back')}
                </button>
                <button
                  type="submit"
                  className="flex-1 flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] hover:brightness-110 py-2.5 text-[0.90625rem] font-semibold text-white cursor-pointer"
                >
                  {t('common.next')}
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </m.form>
          )}

          {step === 3 && (
            <m.form
              key="step-3"
              onSubmit={finish}
              initial={{ opacity: 0, x: 18 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -18 }}
              transition={{ duration: 0.2 }}
              className="mt-7 space-y-5"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                <Server className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-[1.5rem] font-semibold tracking-tight text-white">
                  {t('onboarding.deviceTitle')}
                </h1>
                <p className="mt-1 text-[0.875rem] text-[var(--text-2)]">{t('onboarding.deviceDesc')}</p>
              </div>

              <div>
                <label className="block text-[0.75rem] text-[var(--text-2)] mb-1.5 ml-1">
                  {t('onboarding.deviceName')}
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder={t('onboarding.deviceNamePlaceholder')}
                  className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-3 text-[0.9375rem] text-white outline-none"
                />
              </div>

              {codeRequired && (
                <div>
                  <label htmlFor="setup-code" className="block text-[0.75rem] text-[var(--text-2)] mb-1.5 ml-1">
                    {t('onboarding.setupCode')}
                  </label>
                  <input
                    id="setup-code"
                    required
                    type="text"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={32}
                    aria-describedby="setup-code-hint"
                    value={setupCode}
                    onChange={(e) => setSetupCode(e.target.value)}
                    className="w-full rounded-full bg-[var(--surface-2)] border border-[var(--border)] focus:border-[var(--accent)] px-4 py-3 text-[0.9375rem] text-white outline-none"
                  />
                  <p id="setup-code-hint" className="mt-1 ml-2 text-[0.71875rem] text-[var(--text-2)]">
                    {t('onboarding.setupCodeHint')} <code>sudo cat /var/lib/hublo/setup-token</code>
                  </p>
                </div>
              )}

              {error && (
                <div className="rounded-2xl bg-[var(--danger-soft)] border border-[var(--danger)]/30 px-3.5 py-2 text-[0.8125rem] text-[#ff8980]">
                  {error}
                </div>
              )}

              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  disabled={submitting}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-4 py-2.5 text-[0.875rem] font-medium text-white/90 cursor-pointer"
                >
                  <ArrowLeft className="h-4 w-4" />
                  {t('common.back')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex-1 flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] hover:brightness-110 py-2.5 text-[0.90625rem] font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  <Check className="h-4 w-4" />
                  {t('onboarding.setupComplete')}
                </button>
              </div>
            </m.form>
          )}
        </AnimatePresence>
      </m.div>
    </div>
  );
};
