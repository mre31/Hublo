export type Level = 'normal' | 'warn' | 'critical';

/** Percentages and °C share the same thresholds. */
export function levelOf(value: number): Level {
  if (value >= 90) return 'critical';
  if (value >= 70) return 'warn';
  return 'normal';
}

const BAR: Record<Level, string> = {
  normal: 'bg-[var(--accent)]',
  warn: 'bg-amber-400',
  critical: 'bg-[#ff5a4f]',
};

export function barColor(percent: number): string {
  return BAR[levelOf(percent)];
}

/** Text color for a temperature in °C, whatever unit it is shown in. */
export function tempColor(celsius: number | null | undefined, normal: string): string {
  const level = levelOf(celsius ?? 0);
  return level === 'critical' ? 'text-[#ff7b72]' : level === 'warn' ? 'text-amber-300' : normal;
}
