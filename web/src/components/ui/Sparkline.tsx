import React from 'react';
import { HISTORY_MS, UsageSample } from '../../hooks/useUsageStream';

const W = 100;
const H = 32;

/** The window grows from one minute to five, so a freshly opened page is not almost empty. */
export const Sparkline: React.FC<{
  samples: UsageSample[];
  series: { value: (s: UsageSample) => number; color: string }[];
  max: number;
  title: string;
  className?: string;
}> = ({ samples, series, max, title, className = '' }) => {
  const end = samples.length > 0 ? samples[samples.length - 1].at : 0;
  const span = Math.min(HISTORY_MS, Math.max(60_000, end - (samples[0]?.at ?? end)));
  const x = (at: number) => W - ((end - at) / span) * W;
  const y = (value: number) => H - 1 - (Math.min(max, Math.max(0, value)) / Math.max(1, max)) * (H - 2);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={title}
      className={`overflow-visible ${className}`}
    >
      <title>{title}</title>
      <rect width={W} height={H} fill="transparent" />
      <line x1="0" y1={H - 1} x2={W} y2={H - 1} stroke="rgba(255,255,255,0.12)" vectorEffect="non-scaling-stroke" />
      {samples.length > 1 &&
        series.map((s) => (
          <polyline
            key={s.color}
            points={samples.map((p) => `${x(p.at).toFixed(2)},${y(s.value(p)).toFixed(2)}`).join(' ')}
            fill="none"
            stroke={s.color}
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
    </svg>
  );
};
