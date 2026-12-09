import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { api } from '../../api/client';
import { AppStatus, User } from '../../api/types';
import { useI18n } from '../../i18n';
import { greetingKey } from '../../lib/format';
import { openCommandPalette } from './paletteEvents';

export const HomeHeader: React.FC<{ user: User; statuses: AppStatus[] }> = ({ user, statuses }) => {
  const { t, lang } = useI18n();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const { data: containers, isError: dockerError } = useQuery({
    queryKey: ['docker-containers'],
    queryFn: api.dockerContainers,
    retry: false,
    refetchInterval: 30_000,
  });

  const locale = lang === 'tr' ? 'tr-TR' : 'en-US';
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', weekday: 'long' }).format(now);
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);

  const summary: string[] = [];
  if (containers && !dockerError) {
    const running = containers.filter((c) => c.state === 'running').length;
    summary.push(t(running === 1 ? 'desktop.runningOne' : 'desktop.runningMany', { count: running }));
  }
  const down = statuses.filter((s) => s.status === 'down').length;
  if (down > 0) {
    summary.push(t(down === 1 ? 'desktop.downOne' : 'desktop.downMany', { count: down }));
  } else if (statuses.some((s) => s.status === 'up')) {
    summary.push(t('desktop.allReachable'));
  }

  const sentence = summary.join(', ');

  return (
    <>
      {/* Top-left corner on wide screens; above the greeting where it would collide with it. */}
      <motion.div
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="flex w-full flex-col items-start text-left xl:absolute xl:left-6 xl:top-5 xl:w-[300px]"
      >
        <p className="text-[14px] text-white/80 tabular-nums desktop-text-shadow">
          {date} · {time}
        </p>
        {/* Keeps its height while loading so that nothing below jumps. */}
        <p className="mt-0.5 min-h-5 text-[13px] text-white/65 desktop-text-shadow">
          {sentence && `${sentence.charAt(0).toLocaleUpperCase(locale)}${sentence.slice(1)}.`}
        </p>
        <button
          type="button"
          onClick={openCommandPalette}
          className="hublo-glass-card mt-2.5 flex items-center gap-2 rounded-full px-4 py-1.5 text-[13px] text-white/65 hover:text-white cursor-pointer"
        >
          <Search className="h-3.5 w-3.5" />
          {t('palette.hint')}
          <kbd className="hidden sm:inline rounded-md bg-white/10 px-1.5 text-[11px]">Ctrl K</kbd>
        </button>
      </motion.div>

      <motion.header
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="mt-6 xl:mt-0 flex flex-col items-center text-center"
      >
        <h1 className="text-[30px] sm:text-[40px] font-semibold tracking-[-0.02em] text-white desktop-text-shadow">
          {t(greetingKey(now), { name: user.displayName })}
        </h1>
      </motion.header>
    </>
  );
};
