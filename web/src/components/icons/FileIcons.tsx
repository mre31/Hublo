import React, { useId } from 'react';
import { getExtension } from '../../lib/format';

export const FolderSvg: React.FC<{ size?: number; className?: string }> = ({
  size = 64,
  className,
}) => {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-back`} x1="32" y1="8" x2="32" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--accent-strong, #72d24c)" />
          <stop offset="100%" stopColor="var(--accent-deep, #357c1c)" />
        </linearGradient>
        <linearGradient id={`${id}-front`} x1="32" y1="18" x2="32" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--accent-strong, #76da4e)" />
          <stop offset="45%" stopColor="var(--accent, #5fbf3a)" />
          <stop offset="100%" stopColor="var(--accent-deep, #3c8621)" />
        </linearGradient>
        <linearGradient id={`${id}-shine`} x1="32" y1="18" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="white" stopOpacity="0.28" />
          <stop offset="100%" stopColor="white" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* Back tab */}
      <path
        d="M6 15.5C6 12.46 8.46 10 11.5 10H23.2C24.85 10 26.4 10.74 27.45 12.02L29.6 14.6C30.25 15.4 31.22 15.86 32.25 15.86H52.5C55.54 15.86 58 18.32 58 21.36V48.5C58 51.54 55.54 54 52.5 54H11.5C8.46 54 6 51.54 6 48.5V15.5Z"
        fill={`url(#${id}-back)`}
      />
      {/* Front folder face */}
      <rect x="6" y="19" width="52" height="35" rx="6.5" fill={`url(#${id}-front)`} />
      <rect x="6" y="19" width="52" height="15" rx="6.5" fill={`url(#${id}-shine)`} />
      <rect x="6.5" y="19.5" width="51" height="34" rx="6" stroke="white" strokeOpacity="0.16" />
    </svg>
  );
};

export const FileTypeGlyph: React.FC<{
  filename: string;
  mime?: string | null;
  size?: number;
  className?: string;
}> = ({ filename, mime, size = 64, className }) => {
  const id = useId();
  const ext = getExtension(filename);

  // PDF (red)
  if (ext === 'pdf' || mime === 'application/pdf') {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-pdf`} x1="32" y1="6" x2="32" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="55%" stopColor="#f8d2d2" />
            <stop offset="100%" stopColor="#e57373" />
          </linearGradient>
        </defs>
        <path d="M13 10C13 7.79 14.79 6 17 6H38L51 19V54C51 56.21 49.21 58 47 58H17C14.79 58 13 56.21 13 54V10Z" fill={`url(#${id}-pdf)`} />
        <path d="M38 6V16C38 17.66 39.34 19 41 19H51L38 6Z" fill="#d35858" fillOpacity="0.55" />
        <rect x="19" y="34" width="26" height="13" rx="3.5" fill="#d93b3b" />
        <text x="32" y="43.5" textAnchor="middle" fill="white" fontSize="8.8" fontWeight="700" fontFamily="Inter, sans-serif">PDF</text>
      </svg>
    );
  }

  // Word / Doc (blue)
  if (['doc', 'docx', 'odt', 'rtf'].includes(ext)) {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-doc`} x1="32" y1="6" x2="32" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#b9d6ff" />
            <stop offset="45%" stopColor="#6c9ff8" />
            <stop offset="100%" stopColor="#356ce0" />
          </linearGradient>
        </defs>
        <path d="M13 10C13 7.79 14.79 6 17 6H38L51 19V54C51 56.21 49.21 58 47 58H17C14.79 58 13 56.21 13 54V10Z" fill={`url(#${id}-doc)`} />
        <path d="M38 6V16C38 17.66 39.34 19 41 19H51L38 6Z" fill="#2350b8" fillOpacity="0.55" />
        <rect x="20" y="28" width="24" height="3" rx="1.5" fill="white" fillOpacity="0.88" />
        <rect x="20" y="35" width="24" height="3" rx="1.5" fill="white" fillOpacity="0.72" />
        <rect x="20" y="42" width="16" height="3" rx="1.5" fill="white" fillOpacity="0.62" />
      </svg>
    );
  }

  // Presentation (coral/orange)
  if (['ppt', 'pptx', 'key', 'odp'].includes(ext)) {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-ppt`} x1="32" y1="6" x2="32" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#ffd1bd" />
            <stop offset="45%" stopColor="#f38b6b" />
            <stop offset="100%" stopColor="#c94c31" />
          </linearGradient>
        </defs>
        <path d="M13 10C13 7.79 14.79 6 17 6H38L51 19V54C51 56.21 49.21 58 47 58H17C14.79 58 13 56.21 13 54V10Z" fill={`url(#${id}-ppt)`} />
        <path d="M38 6V16C38 17.66 39.34 19 41 19H51L38 6Z" fill="#9c321b" fillOpacity="0.55" />
        <rect x="19" y="27" width="26" height="17" rx="3" fill="white" fillOpacity="0.28" stroke="white" strokeOpacity="0.7" strokeWidth="1.5" />
        <circle cx="28" cy="35.5" r="4.5" fill="white" fillOpacity="0.9" />
      </svg>
    );
  }

  // Audio (pink/violet)
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'].includes(ext) || mime?.startsWith('audio/')) {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-aud`} x1="16" y1="6" x2="48" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#ffcae9" />
            <stop offset="45%" stopColor="#e879c8" />
            <stop offset="100%" stopColor="#9c42c4" />
          </linearGradient>
        </defs>
        <path d="M13 10C13 7.79 14.79 6 17 6H38L51 19V54C51 56.21 49.21 58 47 58H17C14.79 58 13 56.21 13 54V10Z" fill={`url(#${id}-aud)`} />
        <path d="M38 6V16C38 17.66 39.34 19 41 19H51L38 6Z" fill="#77269c" fillOpacity="0.45" />
        {/* Waveform bars */}
        <rect x="21" y="34" width="3" height="10" rx="1.5" fill="white" />
        <rect x="26" y="28" width="3" height="22" rx="1.5" fill="white" />
        <rect x="31" y="24" width="3" height="30" rx="1.5" fill="white" />
        <rect x="36" y="30" width="3" height="18" rx="1.5" fill="white" />
        <rect x="41" y="35" width="3" height="8" rx="1.5" fill="white" />
      </svg>
    );
  }

  // Archive / Disk image (tan/brown box)
  if (['zip', 'tar', 'gz', 'zst', '7z', 'rar', 'dmg', 'iso', 'xz'].includes(ext)) {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-arc`} x1="32" y1="12" x2="32" y2="56" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#d9b382" />
            <stop offset="55%" stopColor="#b38856" />
            <stop offset="100%" stopColor="#7a5732" />
          </linearGradient>
        </defs>
        <rect x="13" y="14" width="38" height="42" rx="6" fill={`url(#${id}-arc)`} />
        <rect x="13" y="14" width="38" height="11" rx="4" fill="#ecd0a6" fillOpacity="0.45" />
        <rect x="28" y="14" width="8" height="16" rx="1.5" fill="#5e4123" fillOpacity="0.65" />
        <rect x="26" y="37" width="12" height="8" rx="2" fill="white" fillOpacity="0.82" />
        <text x="32" y="43.5" textAnchor="middle" fill="#5e4123" fontSize="6.5" fontWeight="700" fontFamily="Inter, sans-serif">
          {(ext || 'ZIP').toUpperCase().slice(0, 3)}
        </text>
      </svg>
    );
  }

  // Text / Code (crisp light notepad with blue accent header like Codes.txt in files.webp)
  if (
    ['txt', 'md', 'json', 'yml', 'yaml', 'toml', 'js', 'ts', 'tsx', 'rs', 'py', 'sh', 'log', 'xml', 'csv', 'sql'].includes(ext) ||
    mime?.startsWith('text/')
  ) {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-txt`} x1="32" y1="6" x2="32" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#f3f5f8" />
            <stop offset="100%" stopColor="#c4ccd6" />
          </linearGradient>
        </defs>
        <path d="M13 10C13 7.79 14.79 6 17 6H47C49.21 6 51 7.79 51 10V45L38 58H17C14.79 58 13 56.21 13 54V10Z" fill={`url(#${id}-txt)`} />
        <path d="M13 10C13 7.79 14.79 6 17 6H47C49.21 6 51 7.79 51 10V17H13V10Z" fill="#4f6ef7" />
        <path d="M38 58V48C38 46.34 39.34 45 41 45H51L38 58Z" fill="#9ea8b8" />
        <rect x="20" y="25" width="24" height="2.8" rx="1.4" fill="#6b778c" fillOpacity="0.55" />
        <rect x="20" y="32" width="20" height="2.8" rx="1.4" fill="#6b778c" fillOpacity="0.45" />
        <rect x="20" y="39" width="15" height="2.8" rx="1.4" fill="#6b778c" fillOpacity="0.45" />
      </svg>
    );
  }

  // Default / epub / generic clean white document
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-gen`} x1="32" y1="6" x2="32" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#ced5df" />
        </linearGradient>
      </defs>
      <path d="M13 10C13 7.79 14.79 6 17 6H38L51 19V54C51 56.21 49.21 58 47 58H17C14.79 58 13 56.21 13 54V10Z" fill={`url(#${id}-gen)`} />
      <path d="M38 6V16C38 17.66 39.34 19 41 19H51L38 6Z" fill="#a2adbc" />
      <rect x="20" y="25" width="24" height="2.6" rx="1.3" fill="#7c8798" fillOpacity="0.5" />
      <rect x="20" y="32" width="24" height="2.6" rx="1.3" fill="#7c8798" fillOpacity="0.5" />
      <rect x="20" y="39" width="24" height="2.6" rx="1.3" fill="#7c8798" fillOpacity="0.5" />
      <rect x="20" y="46" width="14" height="2.6" rx="1.3" fill="#7c8798" fillOpacity="0.4" />
    </svg>
  );
};
