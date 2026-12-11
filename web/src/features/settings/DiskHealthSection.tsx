import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, AlertTriangle, RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { DiskHealth, HealthStatus } from '../../api/types';
import { useToast } from '../../components/ui/toastContext';
import { TranslationKey, useI18n } from '../../i18n';
import { formatBytes } from '../../lib/format';

const STATUS_STYLE: Record<HealthStatus, string> = {
  ok: 'bg-emerald-400/15 text-emerald-300',
  warning: 'bg-amber-400/15 text-amber-300',
  critical: 'bg-[var(--danger-soft)] text-[#ff847b]',
  unknown: 'bg-white/10 text-white/70',
};

const FINDING_CODES = [
  'smart_failed',
  'attribute_failing',
  'pending_sectors',
  'offline_uncorrectable',
  'reallocated_sectors',
  'reported_uncorrectable',
  'selftest_failed',
  'critical_warning',
  'spare_low',
  'media_errors',
  'wear_high',
  'temperature_high',
] as const;

const findingKey = (code: string): TranslationKey | null =>
  (FINDING_CODES as readonly string[]).includes(code) ? (`health.finding.${code}` as TranslationKey) : null;

const Metric: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="min-w-0">
    <div className="text-[0.71875rem] text-[var(--text-3)]">{label}</div>
    <div className="text-[0.84375rem] text-white/90 tabular-nums">{value}</div>
  </div>
);

const DiskCard: React.FC<{ disk: DiskHealth }> = ({ disk }) => {
  const { t } = useI18n();
  return (
    <div className="p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[0.9375rem] font-medium text-white truncate">{disk.model ?? disk.devPath}</span>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[0.6875rem] uppercase text-white/70">
              {disk.kind === 'unknown' ? '—' : disk.kind}
            </span>
          </div>
          <div className="text-[0.78125rem] text-[var(--text-2)] tabular-nums">
            {disk.devPath} · {formatBytes(disk.size)}
          </div>
        </div>
        <span className={`rounded-full px-3 py-1 text-[0.78125rem] font-medium ${STATUS_STYLE[disk.status]}`}>
          {t(`health.${disk.status}` as TranslationKey)}
        </span>
      </div>

      {disk.error ? (
        <p className="mt-3 text-[0.8125rem] text-[var(--text-2)]">{t(`health.err.${disk.error}` as TranslationKey)}</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-2.5">
            {disk.temperatureC !== null && (
              <Metric label={t('health.temperature')} value={`${disk.temperatureC}°C`} />
            )}
            {disk.powerOnHours !== null && (
              <Metric label={t('health.powerOn')} value={t('health.hours', { count: disk.powerOnHours })} />
            )}
            {disk.percentageUsed !== null && (
              <Metric label={t('health.wear')} value={`${disk.percentageUsed}%`} />
            )}
            {disk.reallocatedSectors !== null && (
              <Metric label={t('health.reallocated')} value={String(disk.reallocatedSectors)} />
            )}
            {disk.pendingSectors !== null && (
              <Metric label={t('health.pending')} value={String(disk.pendingSectors)} />
            )}
          </div>
          {disk.findings.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {disk.findings.map((finding) => {
                const key = findingKey(finding.code);
                return (
                  <li
                    key={finding.code}
                    className={`flex items-start gap-2 rounded-xl px-3 py-2 text-[0.8125rem] ${STATUS_STYLE[finding.severity]}`}
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{key ? t(key, { value: finding.value ?? '' }) : finding.code}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {disk.stale && <p className="mt-2 text-[0.75rem] text-[var(--text-3)]">{t('health.stale')}</p>}
        </>
      )}
    </div>
  );
};

export const DiskHealthSection: React.FC = () => {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { pushToast } = useToast();
  const [checking, setChecking] = useState(false);
  const { data: report, isLoading } = useQuery({
    queryKey: ['disk-health'],
    queryFn: () => api.diskHealth(),
    retry: false,
    refetchInterval: 5 * 60_000,
  });

  const recheck = async () => {
    setChecking(true);
    try {
      qc.setQueryData(['disk-health'], await api.diskHealth(true));
    } catch {
      pushToast({ kind: 'error', title: t('common.error') });
    } finally {
      setChecking(false);
    }
  };

  const reasonKeys = {
    not_installed: ['health.notInstalled', 'health.notInstalledDesc'],
    helper_missing: ['health.helperMissing', 'health.helperMissingDesc'],
    permission_denied: ['health.permissionDenied', 'health.permissionDeniedDesc'],
    failed: ['health.failed', null],
  } as const;

  return (
    <section className="mb-6">
      <div className="mb-2.5 flex items-center justify-between gap-3 px-1">
        <div>
          <h3 className="flex items-center gap-2 text-[1rem] font-semibold text-white">
            <Activity className="h-4 w-4" />
            {t('health.title')}
          </h3>
          <p className="text-[0.78125rem] text-[var(--text-2)]">{t('health.desc')}</p>
        </div>
        <button
          type="button"
          disabled={checking}
          onClick={recheck}
          className="flex items-center gap-2 rounded-full bg-[var(--surface-2)] hover:bg-[var(--surface-3)] px-3.5 py-1.5 text-[0.8125rem] font-medium text-white cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
          {checking ? t('health.checking') : t('health.recheck')}
        </button>
      </div>
      <div className="rounded-[22px] bg-[var(--surface-1)] border border-[var(--border)] divide-y divide-white/[0.06]">
        {isLoading ? (
          <div className="p-6 text-[0.875rem] text-[var(--text-2)]">{t('common.loading')}</div>
        ) : !report ? (
          <div className="p-6 text-[0.875rem] text-[var(--text-2)]">{t('health.failed')}</div>
        ) : !report.available ? (
          <div className="p-5">
            <div className="flex items-center gap-2 text-[0.90625rem] font-medium text-amber-300">
              <AlertTriangle className="h-4 w-4" />
              {t(reasonKeys[report.reason ?? 'failed'][0])}
            </div>
            {reasonKeys[report.reason ?? 'failed'][1] && (
              <p className="mt-1.5 text-[0.8125rem] text-[var(--text-2)]">
                {t(reasonKeys[report.reason ?? 'failed'][1] as TranslationKey)}
              </p>
            )}
          </div>
        ) : (
          report.disks.map((disk) => <DiskCard key={disk.id} disk={disk} />)
        )}
      </div>
    </section>
  );
};
