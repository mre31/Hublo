import React from 'react';
import { DialogFrame } from './WindowFrame';
import { useI18n } from '../../i18n';

export const ConfirmDialog: React.FC<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}> = ({
  open,
  title,
  description,
  confirmLabel,
  danger = false,
  loading = false,
  onCancel,
  onConfirm,
}) => {
  const { t } = useI18n();
  if (!open) return null;

  return (
    <DialogFrame onClose={onCancel} maxWidthClass="max-w-[420px]" zIndexClass="z-[70]" ariaLabel={title}>
      <div className="p-6">
        <h3 className="text-[1.1875rem] font-semibold text-white/95">{title}</h3>
        <p className="mt-2 text-[0.875rem] leading-relaxed text-[var(--text-2)]">{description}</p>
        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-4 py-2 text-[0.875rem] font-medium text-white/90 transition-colors cursor-pointer"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            className={`rounded-full px-5 py-2 text-[0.875rem] font-medium text-white transition-colors cursor-pointer disabled:opacity-50 ${
              danger
                ? 'bg-[var(--danger)] hover:brightness-110'
                : 'bg-[var(--accent)] hover:brightness-110'
            }`}
          >
            {confirmLabel || t('common.confirm')}
          </button>
        </div>
      </div>
    </DialogFrame>
  );
};
