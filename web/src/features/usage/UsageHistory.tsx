import { memo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { UsageHistory as History, UsageHistoryPoint, UsageHistoryRange } from '../../api/types';
import { useI18n } from '../../i18n';
import { dateTimeFormat, formatBytesCompact, formatRate } from '../../lib/format';

const RANGES = [
  ['1h', 'usage.historyHour'],
  ['24h', 'usage.historyDay'],
  ['7d', 'usage.historyWeek'],
] as const;

const METRICS = {
  cpu: { label: 'widget.cpu', field: 'cpuPercent' },
  memory: { label: 'widget.memory', field: 'memoryUsed' },
  network: { label: 'widget.network', field: 'rxBytesPerSec' },
  gpu: { label: 'widget.gpu', field: 'gpuPercent' },
} as const;

type Metric = keyof typeof METRICS;
type Field = Exclude<keyof UsageHistoryPoint, 'ts'>;

const WIDTH = 400;
const TOP = 4;
const BOTTOM = 92;

function buildPath(history: History, field: Field, ceiling: number) {
  const start = Date.parse(history.start);
  const duration = Date.parse(history.end) - start;
  let previous = -Infinity;
  let path = '';
  for (const point of history.points) {
    const value = point[field];
    if (value === null) continue;
    const ts = Date.parse(point.ts);
    const x = (WIDTH * (ts - start) / duration).toFixed(2);
    const y = (BOTTOM - (BOTTOM - TOP) * Math.min(1, value / ceiling)).toFixed(2);
    if (ts - previous <= history.bucketSecs * 1000) {
      path += `L${x},${y}`;
    } else {
      // A zero-length segment with round end caps also shows isolated readings.
      path += `M${x},${y}h0`;
    }
    previous = ts;
  }
  return path;
}

function HistoryPlot({ history, metric, range, memoryTotal }: {
  history: History;
  metric: Metric;
  range: UsageHistoryRange;
  memoryTotal: number;
}) {
  const { lang, t } = useI18n();
  const { field, label } = METRICS[metric];
  const ceiling = metric === 'memory'
    ? Math.max(1, memoryTotal, ...history.points.map((point) => point.memoryUsed))
    : metric === 'network'
      ? Math.max(1, ...history.points.map((point) => Math.max(point.rxBytesPerSec, point.txBytesPerSec)))
      : 100;
  const formatValue = metric === 'memory'
    ? formatBytesCompact
    : metric === 'network' ? formatRate : (value: number) => `${value}%`;
  const time = dateTimeFormat(lang, range === '7d'
    ? { month: 'short', day: 'numeric' }
    : {
        ...(range === '24h' && { month: 'short', day: 'numeric' }),
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });

  return (
    <figure aria-label={t(label)} className="text-[0.75rem] text-[var(--text-2)] tabular-nums">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-stretch gap-x-2 gap-y-1">
        <div className="flex flex-col justify-between text-right leading-none">
          <span>{formatValue(ceiling)}</span>
          <span>{formatValue(0)}</span>
        </div>
        <svg
          viewBox={`0 0 ${WIDTH} 96`}
          preserveAspectRatio="none"
          className="block h-24 w-full overflow-visible"
          aria-hidden="true"
        >
          {[TOP, (TOP + BOTTOM) / 2, BOTTOM].map((y) => (
            <line
              key={y}
              x1="0" x2={WIDTH} y1={y} y2={y}
              stroke="var(--border)"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {metric === 'network' && (
            <path
              d={buildPath(history, 'txBytesPerSec', ceiling)}
              fill="none"
              stroke="var(--text-2)"
              strokeDasharray="4 4"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <path
            d={buildPath(history, field, ceiling)}
            fill="none"
            stroke="var(--accent)"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div className="col-start-2 flex justify-between gap-2">
          <time dateTime={history.start}>{time.format(Date.parse(history.start))}</time>
          <time dateTime={history.end}>{time.format(Date.parse(history.end))}</time>
        </div>
      </div>
      {metric === 'network' && (
        <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          <span className="flex items-center gap-2">
            <span className="w-4 border-t-2 border-[var(--accent)]" />
            {t('widget.down')}
          </span>
          <span className="flex items-center gap-2">
            <span className="w-4 border-t-2 border-dashed border-current" />
            {t('widget.up')}
          </span>
        </figcaption>
      )}
    </figure>
  );
}

export const UsageHistory = memo(function UsageHistory({ metric, range, onRangeChange, memoryTotal }: {
  metric: Metric;
  range: UsageHistoryRange;
  onRangeChange: (range: UsageHistoryRange) => void;
  memoryTotal: number;
}) {
  const { t } = useI18n();
  const { data, isPending } = useQuery({
    queryKey: ['usage-history', range],
    queryFn: () => api.systemUsageHistory(range),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  const hasReadings = data?.points.some((point) => point[METRICS[metric].field] !== null);
  return (
    <section className="mt-4 rounded-[18px] border border-[var(--border)] bg-[var(--surface-1)] p-3 sm:p-4">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[0.875rem] font-semibold">
          {t('usage.history', { metric: t(METRICS[metric].label) })}
        </h2>
        <div role="group" aria-label={t('usage.historyRange')} className="flex rounded-full bg-[var(--surface-2)] p-1">
          {RANGES.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={range === value}
              className={`cursor-pointer whitespace-nowrap rounded-full border px-2 py-1 text-[0.75rem] font-medium sm:px-3 ${
                range === value
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-white'
                  : 'border-transparent text-[var(--text-2)] hover:bg-[var(--surface-3)]'
              }`}
              onClick={() => onRangeChange(value)}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </header>
      {data?.available && hasReadings ? (
        <HistoryPlot history={data} metric={metric} range={range} memoryTotal={memoryTotal} />
      ) : (
        <p role="status" className="grid min-h-28 place-items-center text-center text-[0.8125rem] text-[var(--text-2)]">
          {isPending ? t('common.loading') : data?.available ? t('usage.historyEmpty') : t('usage.historyUnavailable')}
        </p>
      )}
    </section>
  );
});
