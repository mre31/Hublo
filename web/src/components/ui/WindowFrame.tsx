import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { m, useIsPresent } from 'framer-motion';
import { X } from 'lucide-react';
import { useI18n } from '../../i18n';

// Windows and dialogs stack, and Escape closes only the topmost one. With one listener each,
// the window underneath registered first and closed together with any dialog opened over it.
const escapeLayers: { current: () => void }[] = [];

function onEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const top = escapeLayers[escapeLayers.length - 1];
  if (!top) return;
  e.preventDefault();
  top.current();
}

function useEscapeLayer(onClose: () => void) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const layer = onCloseRef;
    escapeLayers.push(layer);
    if (escapeLayers.length === 1) window.addEventListener('keydown', onEscape);
    return () => {
      const index = escapeLayers.lastIndexOf(layer);
      if (index !== -1) escapeLayers.splice(index, 1);
      if (escapeLayers.length === 0) window.removeEventListener('keydown', onEscape);
    };
  }, []);
}

export const WindowFrame: React.FC<{
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  ariaLabel?: string;
}> = ({ onClose, children, className = '', ariaLabel }) => {
  const { t } = useI18n();

  useEscapeLayer(onClose);

  return (
    <div
      className="fixed inset-0 z-30 flex justify-center items-end md:items-start md:pt-[52px] pointer-events-none"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
    >
      {/* Click outside closes window */}
      <div
        className="fixed inset-0 pointer-events-auto"
        onClick={onClose}
        aria-hidden="true"
      />
      <m.div
        initial={{ opacity: 0, y: 26, scale: 0.965 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 320, damping: 32, mass: 0.9 }}
        className={`hublo-window pointer-events-auto relative flex flex-col w-full h-[100dvh] md:w-[92vw] md:max-w-[1400px] md:h-[calc(100dvh-52px)] rounded-t-[28px] md:rounded-t-[38px] md:rounded-b-none border-b-0 overflow-hidden ${className}`}
      >
        <button
          type="button"
          onClick={onClose}
          title={t('common.close')}
          aria-label={t('common.close')}
          className="absolute top-4 right-4 md:top-6 md:right-6 z-20 flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.12] hover:bg-white/[0.22] text-white/80 hover:text-white transition-colors cursor-pointer"
        >
          <X className="h-4 w-4" strokeWidth={2.2} />
        </button>
        {children}
      </m.div>
    </div>
  );
};

export const DialogFrame: React.FC<{
  onClose: () => void;
  children: React.ReactNode;
  maxWidthClass?: string;
  ariaLabel?: string;
  zIndexClass?: string;
}> = ({
  onClose,
  children,
  maxWidthClass = 'max-w-[860px]',
  ariaLabel,
  zIndexClass = 'z-50',
}) => {
  const { t } = useI18n();
  const isPresent = useIsPresent();

  useEscapeLayer(onClose);

  // The backdrop must fade out with the dialog. When it was a plain div it stayed fully blurred
  // for the whole exit animation and then vanished in a single frame, which read as a stutter.
  return createPortal(
    <m.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
      className={`fixed inset-0 ${zIndexClass} flex flex-col items-center justify-center p-4 sm:p-6 bg-black/45 backdrop-blur-md ${
        isPresent ? '' : 'pointer-events-none'
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onClick={onClose}
    >
      <m.div
        initial={{ opacity: 0, scale: 0.95, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 12 }}
        transition={{ type: 'spring', stiffness: 340, damping: 30 }}
        onClick={(e) => e.stopPropagation()}
        className={`hublo-dialog hublo-dialog-flat w-full ${maxWidthClass} max-h-[82dvh] overflow-hidden rounded-[28px] flex flex-col`}
      >
        {children}
      </m.div>
      <m.button
        type="button"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 8 }}
        transition={{ delay: 0.04 }}
        onClick={onClose}
        title={t('common.close')}
        aria-label={t('common.close')}
        className="mt-4 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/[0.14] hover:bg-white/[0.24] text-white/85 hover:text-white border border-white/10 transition-colors cursor-pointer shadow-lg"
      >
        <X className="h-4 w-4" strokeWidth={2.2} />
      </m.button>
    </m.div>,
    document.body,
  );
};
