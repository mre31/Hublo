import React, { useEffect, useState } from 'react';
import { AppIcon } from '../../api/types';
import { dashboardIconUrl } from '../../lib/format';
import { iconTileBackground, isFullTile } from '../../lib/iconTiles';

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

// Remembered per image so that a redrawn icon does not blink.
const tileCache = new Map<string, boolean>();

export const AppIconView: React.FC<{
  icon: AppIcon;
  name: string;
  size?: number;
  className?: string;
}> = ({ icon, name, size = 64, className = '' }) => {
  const [stage, setStage] = useState<'primary' | 'retry' | 'fallback'>('primary');
  const [measured, setMeasured] = useState<{ src: string; tile: boolean } | null>(null);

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
  const own = icon.kind === 'url' || icon.kind === 'upload';
  if (icon.kind === 'dashboard' && icon.value.trim()) {
    if (stage !== 'fallback') src = dashboardIconUrl(icon.value, stage === 'primary' ? 'svg' : 'png');
  } else if (own && icon.value.trim()) {
    if (stage !== 'fallback') src = icon.value;
  }

  // The user's own square artwork fills the tile; bare logos sit on our background.
  const tile = own && src ? (tileCache.get(src) ?? (measured?.src === src ? measured.tile : null)) : false;
  const slug = own ? name.trim().replace(/\s+/g, '-') : icon.value;

  if (src && stage !== 'fallback') {
    return (
      <div
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          background: tile ? '#16181d' : iconTileBackground(slug),
        }}
        className={`relative flex items-center justify-center overflow-hidden shadow-[0_8px_24px_rgba(0,0,0,0.35)] ${className}`}
      >
        <img
          key={stage}
          // Needed to read the pixels; the retry drops it for sites that refuse.
          crossOrigin={own && stage === 'primary' ? 'anonymous' : undefined}
          src={src}
          referrerPolicy="no-referrer"
          alt={name}
          draggable={false}
          className={`select-none ${tile ? 'h-full w-full object-cover' : 'h-[68%] w-[68%] object-contain'} ${
            tile === null ? 'opacity-0' : ''
          }`}
          onLoad={(e) => {
            if (!own) return;
            const result = isFullTile(e.currentTarget);
            tileCache.set(src, result);
            setMeasured({ src, tile: result });
          }}
          onError={() => setStage(stage === 'primary' ? 'retry' : 'fallback')}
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
