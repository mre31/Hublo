import { createContext, useContext } from 'react';

export type ToastItem = {
  id: string;
  kind: 'info' | 'success' | 'error' | 'upload';
  title: string;
  subtitle?: string;
  progress?: number;
};

export type ToastContextValue = {
  pushToast: (toast: Omit<ToastItem, 'id'>, durationMs?: number) => string;
  updateToast: (id: string, patch: Partial<ToastItem>) => void;
  dismissToast: (id: string) => void;
};

export const ToastContext = createContext<ToastContextValue>({
  pushToast: () => '',
  updateToast: () => {},
  dismissToast: () => {},
});

export const useToast = () => useContext(ToastContext);
