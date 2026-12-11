import React from 'react';
import { useI18n } from '../../i18n';

/**
 * Mock build only. Sits in the strip above windows on wide screens; full-screen
 * sheets cover it on phones. Copy lives here so it stays out of the real build.
 */
export const DemoBadge: React.FC = () => {
  const { lang } = useI18n();
  return (
    <div className="pointer-events-none fixed top-2.5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 whitespace-nowrap rounded-full border border-white/10 bg-black/45 px-3 py-1 text-[0.75rem] font-medium text-white/75 backdrop-blur-xl">
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
      {lang === 'tr' ? 'Demo — örnek veri' : 'Demo — sample data'}
    </div>
  );
};
