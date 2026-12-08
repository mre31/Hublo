import React, { createContext, useContext, useEffect, useState } from 'react';
import { Usage } from '../api/types';
import { api, subscribeUsageStream } from '../api/client';

const UsageContext = createContext<Usage | null>(null);

export const UsageProvider: React.FC<{ enabled: boolean; children: React.ReactNode }> = ({
  enabled,
  children,
}) => {
  const [usage, setUsage] = useState<Usage | null>(null);

  useEffect(() => {
    if (!enabled) {
      setUsage(null);
      return;
    }
    let mounted = true;
    api
      .systemUsage()
      .then((u) => {
        if (mounted) setUsage(u);
      })
      .catch(() => {
        // stream will populate
      });

    const unsub = subscribeUsageStream((next) => {
      if (mounted) setUsage(next);
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, [enabled]);

  return <UsageContext.Provider value={usage}>{children}</UsageContext.Provider>;
};

// eslint-disable-next-line react-refresh/only-export-components
export function useLiveUsage(): Usage | null {
  return useContext(UsageContext);
}
