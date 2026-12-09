import React, { useEffect, useState } from 'react';
import { AppIcon } from '../../api/types';
import { dashboardIconUrl } from '../../lib/format';
import { iconTileBackground } from '../../lib/iconTiles';

const PALETTES = [
  ['#3b82f6', '#1d4ed8'],
  ['#10b981', '#047857'],
  ['#f59e0b', '#b45309'],
  ['#ec4899', '#be185d'],
  ['#8b5cf6', '#5b21b6'],
  ['#06b6d4', '#0e7490'],
  ['#ef4444', '#b91c1c'],
  ['#14b8a6', '#0f766e'],
];

function paletteForName(name: string): [string, string] {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  const [a, b] = PALETTES[Math.abs(hash) % PALETTES.length];
  return [a, b];
}

export const AppIconView: React.FC<{
  icon: AppIcon;
  name: string;
  size?: number;
  className?: string;
}> = ({ icon, name, size = 64, className = '' }) => {
  const [stage, setStage] = useState<'primary' | 'png' | 'fallback'>('primary');

  useEffect(() => {
    setStage('primary');
  }, [icon.kind, icon.value]);

  const radius = Math.max(6, Math.round(size * 0.23));
  const [c1, c2] = paletteForName(name);
  const letters =
    icon.kind === 'letter' && icon.value.trim()
      ? icon.value.trim().slice(0, 2).toUpperCase()
      : name
          .split(/\s+/)
          .map((w) => w[0])
          .join('')
          .slice(0, 2)
          .toUpperCase() || '?';

  let src: string | null = null;
  if (icon.kind === 'dashboard' && icon.value.trim()) {
    if (stage === 'primary') src = dashboardIconUrl(icon.value, 'svg');
    else if (stage === 'png') src = dashboardIconUrl(icon.value, 'png');
  } else if ((icon.kind === 'url' || icon.kind === 'upload') && icon.value.trim()) {
    if (stage === 'primary') src = icon.value;
  }

  // The user's own images fill the whole square; bare logos sit on our background.
  const fullBleed = icon.kind !== 'dashboard';

  if (src && stage !== 'fallback') {
    return (
      <div
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          background: fullBleed ? '#16181d' : iconTileBackground(icon.value),
        }}
        className={`relative flex items-center justify-center overflow-hidden shadow-[0_8px_24px_rgba(0,0,0,0.35)] ${className}`}
      >
        <img
          src={src}
          referrerPolicy="no-referrer"
          alt={name}
          draggable={false}
          className={`select-none ${fullBleed ? 'h-full w-full object-cover' : 'h-[68%] w-[68%] object-contain'}`}
          onError={() => {
            if (icon.kind === 'dashboard' && stage === 'primary') {
              setStage('png');
            } else {
              setStage('fallback');
            }
          }}
        />
      </div>
    );
  }

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: `linear-gradient(135deg, ${c1}, ${c2})`,
        fontSize: Math.max(12, Math.round(size * 0.36)),
      }}
      className={`flex items-center justify-center font-semibold text-white tracking-tight shadow-[0_8px_24px_rgba(0,0,0,0.35)] select-none ${className}`}
    >
      {letters}
    </div>
  );
};
