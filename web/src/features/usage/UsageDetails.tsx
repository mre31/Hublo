import React from 'react';
import { ArrowDown, ArrowUp, HardDrive, Network } from 'lucide-react';
import { DiskUsage, NetworkInterface } from '../../api/types';
import { useI18n } from '../../i18n';
import { formatBytesCompact, formatRate } from '../../lib/format';
import { barColor } from '../../lib/level';

const Empty: React.FC<{ text: string }> = ({ text }) => (
  <div className="p-8 text-center text-[0.84375rem] text-[var(--text-2)]">{text}</div>
);

const RowIcon: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-lg bg-white/10 text-white/75">
    {children}
  </div>
);

export const DiskList: React.FC<{ disks: DiskUsage[] }> = ({ disks }) => {
  const { t } = useI18n();
  if (disks.length === 0) return <Empty text={t('usage.noDisks')} />;

  return disks.map((disk) => {
    const pct = Math.min(100, Math.round((disk.used / Math.max(1, disk.total)) * 100));
    return (
      <div key={disk.mountpoint} className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <RowIcon>
            <HardDrive className="h-3.5 w-3.5" />
          </RowIcon>
          <div className="min-w-0">
            <div className="text-[0.875rem] font-medium text-white/92 truncate">{disk.mountpoint}</div>
            <div className="text-[0.71875rem] text-[var(--text-3)] truncate">
              {disk.device} · {disk.filesystem}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:block w-24 h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full rounded-full ${barColor(pct)} transition-all duration-500`}
              style={{ width: `${Math.max(2, pct)}%` }}
            />
          </div>
          <div className="text-right tabular-nums">
            <div className="text-[0.8125rem] text-[var(--text-2)]">
              {formatBytesCompact(disk.used)} / {formatBytesCompact(disk.total)}
            </div>
            <div className="text-[0.71875rem] text-[var(--text-3)]">
              {t('widget.left', { value: formatBytesCompact(Math.max(0, disk.total - disk.used)) })}
            </div>
          </div>
        </div>
      </div>
    );
  });
};

export const InterfaceList: React.FC<{ interfaces: NetworkInterface[] }> = ({ interfaces }) => {
  const { t } = useI18n();
  if (interfaces.length === 0) return <Empty text={t('usage.noInterfaces')} />;

  return interfaces.map((iface) => (
    <div key={iface.name} className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="flex items-center gap-3 min-w-0">
        <RowIcon>
          <Network className="h-3.5 w-3.5" />
        </RowIcon>
        <div className="min-w-0">
          <div className="text-[0.875rem] font-medium text-white/92 truncate">{iface.name}</div>
          <div className="text-[0.71875rem] text-[var(--text-3)] break-all select-text">
            {iface.addresses.length > 0 ? iface.addresses.join(' · ') : t('usage.noAddress')}
          </div>
          {iface.mac && (
            <div className="text-[0.71875rem] text-[var(--text-3)] select-text">MAC {iface.mac}</div>
          )}
        </div>
      </div>
      <div className="ml-auto shrink-0 text-right tabular-nums">
        <div className="flex items-center justify-end gap-3 text-[0.8125rem] text-[var(--text-2)]">
          <span className="flex items-center gap-1" title={t('widget.down')}>
            <ArrowDown className="h-3 w-3 text-emerald-400" aria-label={t('widget.down')} />
            {formatRate(iface.rxBytesPerSec)}
          </span>
          <span className="flex items-center gap-1" title={t('widget.up')}>
            <ArrowUp className="h-3 w-3 text-sky-400" aria-label={t('widget.up')} />
            {formatRate(iface.txBytesPerSec)}
          </span>
        </div>
        <div className="text-[0.71875rem] text-[var(--text-3)]">
          {t('usage.sinceBoot', {
            down: formatBytesCompact(iface.rxTotalBytes),
            up: formatBytesCompact(iface.txTotalBytes),
          })}
        </div>
      </div>
    </div>
  ));
};
