import React, { useEffect, useState } from 'react';
import { Wallpaper } from '../../api/types';
import { getWallpaperFallbackGradient } from '../../lib/format';

export const WallpaperBackdrop: React.FC<{
  wallpaper?: Wallpaper | null;
  dimmed?: boolean;
}> = React.memo(({ wallpaper, dimmed = false }) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [wallpaper?.url, wallpaper?.id]);

  const fallbackGradient = getWallpaperFallbackGradient(wallpaper?.id || 'forest');

  return (
    <div className="fixed inset-0 z-0 overflow-hidden select-none pointer-events-none">
      <div
        className="absolute inset-0"
        style={{ background: fallbackGradient }}
      />
      {wallpaper?.url && !imgFailed && (
        <>
          <img
            src={wallpaper.url}
            alt=""
            decoding="async"
            fetchPriority="high"
            onError={() => setImgFailed(true)}
            className="absolute inset-0 h-full w-full object-cover"
          />
          {/* Pre-blurred copy faded in by opacity only: animating filter: blur()
              on a full-screen image re-rasterises it on every frame. */}
          <img
            src={wallpaper.url}
            alt=""
            aria-hidden="true"
            decoding="async"
            className={`absolute inset-0 h-full w-full object-cover scale-[1.06] blur-[10px] brightness-[0.65] transition-opacity duration-300 will-change-[opacity] ${
              dimmed ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </>
      )}
      {/* Subtle atmospheric glow for fallback when photo hasn't loaded */}
      {(!wallpaper?.url || imgFailed) && (
        <div
          className={`absolute inset-0 transition-opacity duration-300 ${dimmed ? 'opacity-60' : ''}`}
          style={{
            background:
              'radial-gradient(circle at 22% 18%, rgba(var(--accent-rgb), 0.24), transparent 52%), radial-gradient(circle at 80% 75%, rgba(255,255,255,0.06), transparent 45%)',
          }}
        />
      )}
      {/* Subtle dark vignette for crisp readability */}
      <div
        className={`absolute inset-0 transition-opacity duration-300 ${
          dimmed ? 'bg-black/40' : 'bg-gradient-to-b from-black/32 via-black/14 to-black/48'
        }`}
      />
    </div>
  );
});
