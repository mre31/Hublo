import React, { useId } from 'react';

type IconProps = {
  size?: number;
  className?: string;
};

export const HubloLogo: React.FC<IconProps> = ({ size = 28, className }) => {
  const id = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${id}-bg`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--accent-strong, #72d24c)" />
          <stop offset="100%" stopColor="var(--accent-deep, #357c1c)" />
        </linearGradient>
        <linearGradient id={`${id}-shine`} x1="32" y1="0" x2="32" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="white" stopOpacity="0.34" />
          <stop offset="100%" stopColor="white" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${id}-bg)`} />
      <rect x="3" y="3" width="58" height="29" rx="14" fill={`url(#${id}-shine)`} />
      <rect x="2.5" y="2.5" width="59" height="59" rx="15.5" stroke="white" strokeOpacity="0.22" />
      {/* Stylized Hublo 'H' hub node mark */}
      <path
        d="M21 18V46M43 18V46M21 32H43"
        stroke="white"
        strokeWidth="6.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="32" cy="32" r="5" fill="white" />
    </svg>
  );
};

export const DockHomeIcon: React.FC<IconProps> = ({ size = 56, className }) => {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-bg`} x1="8" y1="4" x2="56" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#35c8a3" />
          <stop offset="55%" stopColor="#1b8a8f" />
          <stop offset="100%" stopColor="#114d63" />
        </linearGradient>
        <linearGradient id={`${id}-glass`} x1="32" y1="2" x2="32" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="white" stopOpacity="0.36" />
          <stop offset="100%" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`${id}-roof`} x1="32" y1="15" x2="32" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#d4f7ef" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-bg)`} />
      <rect x="3" y="3" width="58" height="28" rx="14" fill={`url(#${id}-glass)`} />
      <rect x="2.5" y="2.5" width="59" height="59" rx="14.5" stroke="white" strokeOpacity="0.22" />
      <path
        d="M15 31.5L32 17.5L49 31.5"
        stroke="white"
        strokeWidth="4.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 30.5V46C21 47.65 22.35 49 24 49H40C41.65 49 43 47.65 43 46V30.5L32 21.5L21 30.5Z"
        fill={`url(#${id}-roof)`}
        fillOpacity="0.95"
      />
      <rect x="28.5" y="36" width="7" height="13" rx="3" fill="#146d75" />
    </svg>
  );
};

export const DockFilesIcon: React.FC<IconProps> = ({ size = 56, className }) => {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-bg`} x1="6" y1="4" x2="58" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ff7b54" />
          <stop offset="52%" stopColor="#e24a7b" />
          <stop offset="100%" stopColor="#69268a" />
        </linearGradient>
        <linearGradient id={`${id}-tab`} x1="32" y1="12" x2="32" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffd7bd" />
          <stop offset="100%" stopColor="#ff9a76" />
        </linearGradient>
        <linearGradient id={`${id}-front`} x1="32" y1="22" x2="32" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
          <stop offset="45%" stopColor="#ffe7f0" stopOpacity="0.88" />
          <stop offset="100%" stopColor="#d184cf" stopOpacity="0.82" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-bg)`} />
      <rect x="2.5" y="2.5" width="59" height="59" rx="14.5" stroke="white" strokeOpacity="0.22" />
      {/* Back folder tab */}
      <path
        d="M12 21C12 17.69 14.69 15 18 15H27.2C28.8 15 30.3 15.75 31.2 17L33 19.5H46C49.31 19.5 52 22.19 52 25.5V43C52 46.31 49.31 49 46 49H18C14.69 49 12 46.31 12 43V21Z"
        fill={`url(#${id}-tab)`}
      />
      {/* Paper peeking out */}
      <rect x="16" y="21.5" width="32" height="10" rx="3" fill="white" fillOpacity="0.88" />
      {/* Front folder flap */}
      <rect x="11" y="25" width="42" height="26" rx="7" fill={`url(#${id}-front)`} />
      <rect x="11.5" y="25.5" width="41" height="25" rx="6.5" stroke="white" strokeOpacity="0.45" />
    </svg>
  );
};

export const DockAppsIcon: React.FC<IconProps> = ({ size = 56, className }) => {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-bg`} x1="8" y1="2" x2="56" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3ba4ff" />
          <stop offset="55%" stopColor="#1e64f0" />
          <stop offset="100%" stopColor="#17349e" />
        </linearGradient>
        <linearGradient id={`${id}-shine`} x1="32" y1="2" x2="32" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="white" stopOpacity="0.34" />
          <stop offset="100%" stopColor="white" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-bg)`} />
      <rect x="3" y="3" width="58" height="28" rx="14" fill={`url(#${id}-shine)`} />
      <rect x="2.5" y="2.5" width="59" height="59" rx="14.5" stroke="white" strokeOpacity="0.22" />
      {/* Glossy 2x2 app bento tiles */}
      <rect x="14" y="14" width="16" height="16" rx="5" fill="white" fillOpacity="0.95" />
      <rect x="34" y="14" width="16" height="16" rx="5" fill="#9cd8ff" fillOpacity="0.92" />
      <rect x="14" y="34" width="16" height="16" rx="5" fill="#77bcff" fillOpacity="0.92" />
      <rect x="34" y="34" width="16" height="16" rx="5" fill="white" fillOpacity="0.95" />
      <circle cx="42" cy="22" r="3" fill="#1b5ce4" />
      <path d="M19 42H25M22 39V45" stroke="#1547b8" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
};

export const DockUsageIcon: React.FC<IconProps> = ({ size = 56, className }) => {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-bg`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1b3b36" />
          <stop offset="55%" stopColor="#112725" />
          <stop offset="100%" stopColor="#091516" />
        </linearGradient>
        <linearGradient id={`${id}-line`} x1="10" y1="36" x2="54" y2="24" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2ee6a6" />
          <stop offset="50%" stopColor="#58f5c1" />
          <stop offset="100%" stopColor="#35c4ff" />
        </linearGradient>
        <linearGradient id={`${id}-area`} x1="32" y1="22" x2="32" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#35e8ac" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#35e8ac" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-bg)`} />
      <rect x="2.5" y="2.5" width="59" height="59" rx="14.5" stroke="#4ff5bd" strokeOpacity="0.24" />
      {/* Subtle oscilloscope grid */}
      <path d="M12 22H52M12 34H52M12 46H52" stroke="white" strokeOpacity="0.06" strokeWidth="1" />
      <path
        d="M8 42L17 37L23 41L29 22L36 44L43 30L49 35L56 26V52H8V42Z"
        fill={`url(#${id}-area)`}
      />
      <path
        d="M9 42L17 37L23 41L29 22L36 44L43 30L49 35L55 26"
        stroke={`url(#${id}-line)`}
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="55" cy="26" r="3" fill="#7fffe0" />
    </svg>
  );
};

export const DockTerminalIcon: React.FC<IconProps> = ({ size = 56, className }) => {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-frame`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#efe8d5" />
          <stop offset="55%" stopColor="#d2c7ad" />
          <stop offset="100%" stopColor="#9c9178" />
        </linearGradient>
        <linearGradient id={`${id}-screen`} x1="12" y1="12" x2="52" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1b2621" />
          <stop offset="100%" stopColor="#0d1311" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-frame)`} />
      <rect x="2.5" y="2.5" width="59" height="59" rx="14.5" stroke="white" strokeOpacity="0.4" />
      {/* Retro-modern CRT inner bezel */}
      <rect x="9" y="10" width="46" height="36" rx="8" fill={`url(#${id}-screen)`} />
      <rect x="9.5" y="10.5" width="45" height="35" rx="7.5" stroke="black" strokeOpacity="0.4" />
      <path
        d="M17 22L24 27.5L17 33"
        stroke="#73f5a7"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="28" y="31" width="12" height="3.2" rx="1.6" fill="#73f5a7" />
      {/* Power LED & vent */}
      <rect x="14" y="51.5" width="16" height="3" rx="1.5" fill="#6f6653" fillOpacity="0.65" />
      <circle cx="48" cy="53" r="2.4" fill="#46c978" />
    </svg>
  );
};

export const DockSettingsIcon: React.FC<IconProps> = ({ size = 56, className }) => {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-bg`} x1="8" y1="2" x2="56" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#8d99ae" />
          <stop offset="50%" stopColor="#5a657d" />
          <stop offset="100%" stopColor="#2e3545" />
        </linearGradient>
        <linearGradient id={`${id}-shine`} x1="32" y1="2" x2="32" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="white" stopOpacity="0.34" />
          <stop offset="100%" stopColor="white" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${id}-bg)`} />
      <rect x="3" y="3" width="58" height="27" rx="14" fill={`url(#${id}-shine)`} />
      <rect x="2.5" y="2.5" width="59" height="59" rx="14.5" stroke="white" strokeOpacity="0.25" />
      {/* Three tactile slider tracks */}
      <rect x="13" y="18" width="38" height="5" rx="2.5" fill="#1e2430" fillOpacity="0.7" />
      <rect x="13" y="30" width="38" height="5" rx="2.5" fill="#1e2430" fillOpacity="0.7" />
      <rect x="13" y="42" width="38" height="5" rx="2.5" fill="#1e2430" fillOpacity="0.7" />
      {/* Knobs */}
      <circle cx="24" cy="20.5" r="5.5" fill="white" />
      <circle cx="42" cy="32.5" r="5.5" fill="white" />
      <circle cx="29" cy="44.5" r="5.5" fill="white" />
    </svg>
  );
};
