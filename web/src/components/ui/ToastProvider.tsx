import React, { useCallback, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, Info, UploadCloud, X } from 'lucide-react';
import { ToastContext, ToastItem } from './toastContext';

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id'>, durationMs = 3800) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { ...toast, id }]);
      if (durationMs > 0) {
        setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, durationMs);
      }
      return id;
    },
    [],
  );

  const updateToast = useCallback((id: string, patch: Partial<ToastItem>) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const value = useMemo(
    () => ({ pushToast, updateToast, dismissToast }),
    [pushToast, updateToast, dismissToast],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="fixed bottom-24 right-4 sm:right-6 z-[80] flex flex-col gap-2.5 w-[310px] max-w-[calc(100vw-32px)] pointer-events-none">
        <AnimatePresence initial={false}>
          {toasts.map((toast) => (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 18, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.96 }}
              className="hublo-popover pointer-events-auto rounded-[18px] p-3.5 text-white"
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5 shrink-0">
                  {toast.kind === 'success' && <CheckCircle2 className="h-4 w-4 text-[var(--accent)]" />}
                  {toast.kind === 'error' && <AlertCircle className="h-4 w-4 text-[var(--danger)]" />}
                  {toast.kind === 'info' && <Info className="h-4 w-4 text-sky-400" />}
                  {toast.kind === 'upload' && <UploadCloud className="h-4 w-4 text-[var(--accent)]" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-medium truncate">{toast.title}</div>
                  {toast.subtitle && (
                    <div className="text-[12px] text-[var(--text-2)] truncate mt-0.5">{toast.subtitle}</div>
                  )}
                  {typeof toast.progress === 'number' && (
                    <div className="mt-2 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full w-full origin-left rounded-full bg-[var(--accent)] transition-transform duration-150"
                        style={{ transform: `scaleX(${Math.max(0, Math.min(100, toast.progress)) / 100})` }}
                      />
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="text-white/40 hover:text-white/80 cursor-pointer"
                  aria-label="Dismiss"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
};
