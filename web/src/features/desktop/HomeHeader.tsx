import React from 'react';
import { m } from 'framer-motion';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { AppStatus, User } from '../../api/types';
import { useI18n } from '../../i18n';
import { dateTimeFormat, greetingKey } from '../../lib/format';
import { useMinuteClock } from '../../hooks/useMinuteClock';
import { CommandPalette } from './CommandPalette';

export const HomeHeader: React.FC<{ user: User; statuses: AppStatus[]; paused?: boolean }> = React.memo(({ user, statuses, paused = false }) => {
  const { t, lang } = useI18n();
  const now = useMinuteClock();

  const { data: containers, isError: dockerError } = useQuery({
    queryKey: ['docker-containers'],
    queryFn: api.dockerContainers,
    retry: false,
    // The desktop stays mounted behind open windows; nobody sees it then.
    refetchInterval: paused ? false : 30_000,
  });

  const { data: diskHealth } = useQuery({
    queryKey: ['disk-health'],
    queryFn: () => api.diskHealth(),
    retry: false,
    refetchInterval: 5 * 60_000,
  });

  const locale = lang === 'tr' ? 'tr-TR' : 'en-US';
  const date = dateTimeFormat(lang, { day: 'numeric', month: 'long', weekday: 'long' }).format(now);
  const time = dateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);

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

  const troubled = diskHealth?.available
    ? diskHealth.disks.filter((disk) => disk.status === 'warning' || disk.status === 'critical').length
    : 0;
  if (troubled > 0) {
    summary.push(t(troubled === 1 ? 'desktop.disksAttentionOne' : 'desktop.disksAttentionMany', { count: troubled }));
  }

  const sentence = summary.join(', ');

  return (
    <>
      {/* Top-left corner on wide screens; above the greeting where it would collide with it. */}
      <m.div
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="flex w-full flex-col items-start text-left xl:absolute xl:left-6 xl:top-5 xl:w-[300px]"
      >
        <p className="text-[0.875rem] text-white/80 tabular-nums desktop-text-shadow">
          {date} · {time}
        </p>
        {/* Keeps its height while loading so that nothing below jumps. */}
        <p className="mt-0.5 min-h-5 text-[0.8125rem] text-white/65 desktop-text-shadow">
          {sentence && `${sentence.charAt(0).toLocaleUpperCase(locale)}${sentence.slice(1)}.`}
        </p>
      </m.div>

      <m.header
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="mt-6 xl:mt-0 flex items-center justify-center gap-3 text-center sm:flex-col sm:gap-0"
      >
        <h1 className="text-[1.875rem] sm:text-[2.5rem] font-semibold tracking-[-0.02em] text-white desktop-text-shadow">
          {t(greetingKey(now), { name: user.displayName })}
        </h1>
        <CommandPalette />
      </m.header>
    </>
  );
});
