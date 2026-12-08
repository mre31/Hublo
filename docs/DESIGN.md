# Hublo — Design Spec

Reference images: `referance-design/files.webp`, `referance-design/settings.webp`,
`referance-design/images` (JPEG, "Live Usage" dialog). Study them before building.
They are *inspiration*: reproduce the layout language, spacing, depth and feel, but all
names, logos, app icons and copy are Hublo's own. Never show the word "Umbrel".

## Core concept: a desktop with floating windows

- **Desktop** = full-viewport wallpaper photo (`object-fit: cover`), with a subtle dark
  vignette. Top: greeting ("Günaydın, Emre." / "Good morning, Emre.") centered, below it
  up to 4 widgets in a row (glass cards), below that the app grid (icon 64–72px, rounded
  18px, label under it, white text with soft shadow, status dot for health).
- **Dock** = bottom-center floating bar, glass (`bg rgba(20,20,20,.55)`, blur 24px,
  1px border `rgba(255,255,255,.08)`, radius 22px, padding 8px, icon 56px, gap 10px).
  Icons scale up on hover (spring), small white bar under the active one.
  Dock items: Home, Files, Apps, Live Usage, Terminal, Settings. Dock icons are Hublo's
  own **colorful, glossy, rounded-square illustrations** (custom inline SVG with gradients
  and inner highlight — similar richness to macOS/Umbrel dock icons, NOT flat line icons).
- **Windows** (Files, Settings, Apps, Terminal) = large sheet that slides/zooms up from the
  dock icon, ~92vw × ~90vh max 1400px wide, top-anchored with ~60px top margin,
  radius 36–40px, background `rgba(12,12,12,.82)` + `backdrop-filter: blur(40px) saturate(140%)`,
  1px top-edge highlight `rgba(255,255,255,.10)`, big shadow. Desktop behind gets dimmed +
  blurred. Close button: 28px circle top-right, `rgba(255,255,255,.12)`, × icon.
  Esc closes. Each window has its own route (`/files/*`, `/settings/*`, `/apps`, `/terminal`).
- **Dialogs** (Live Usage, Add App, rename, confirm…) = smaller centered glass panel
  (radius 28px) with the same material, close button *below* the dialog (circle), as in
  the Live Usage reference.

## Tokens

```
--font: "Inter", system-ui   (Inter via Google Fonts, weights 400/500/600/700; tabular-nums for numbers)
--title: 56px / 700 / -0.02em      (window titles "Files", "Settings")
--h2: 22px / 600
--body: 15px / 400, secondary text rgba(255,255,255,.50)
--small: 13px
--text: rgba(255,255,255,.92)
--text-2: rgba(255,255,255,.55)
--text-3: rgba(255,255,255,.35)
--surface-1: rgba(255,255,255,.04)   (cards, content area)
--surface-2: rgba(255,255,255,.07)   (hover, inputs, pills)
--surface-3: rgba(255,255,255,.11)   (selected sidebar row)
--border: rgba(255,255,255,.07)
--danger: #ff5a4f
--accent: derived from current wallpaper (Wallpaper.accent), e.g. green #5fbf3a for forest,
          orange #e8692c for sunset. Used for: active pill, toggle, progress bars, folder
          icons, selection ring, primary buttons. Provide --accent-soft (accent @ 18%).
--radius: window 38px, card 24px, row group 22px, input/pill 999px, icon tile 14–18px
```

Dark theme only for MVP (glass over photo). `highContrast` setting raises text-2/3 opacity
and border opacity; `fontScale` scales root font size.

## Screens

### Files (see files.webp)
- Left sidebar (~230px, no background): title "Files" (56px) at top; sections:
  Home, Recents, Apps(data), — Favorites (user dirs) — Network devices (+) — External
  storage (eject icon) — bottom: Trash. Rows 36px, icon 20px colored, selected row
  `--surface-3` radius 10px. Section headers 13px `--text-3`.
- Top bar: back/forward chevrons, breadcrumb (home icon › folder icon + names),
  right side: `Folder` (new folder) and `Upload` pill buttons, search pill, grid/list
  segmented toggle (active = accent filled), sort button.
- Content area: rounded panel `--surface-1` radius 28px. Grid: 7 columns at 1440px,
  auto-fill minmax(120px,1fr); item = 64px icon + name (14px) + size/"Folder" (13px text-3).
  Folder icon = accent-colored folder SVG. Image/video files show real thumbnails
  (video with play glyph). Other types: colored document glyphs by type
  (pdf red, docx blue, txt white, mp3 pink, archive tan, epub white).
  Bottom-right: "22 items" counter.
- Interactions: single click select (accent ring), double click open, ⌘/Ctrl/Shift
  multi-select, drag-select box, right-click context menu (glass), drag & drop upload with
  full-area drop overlay, upload progress toast stack bottom-right.
- List view: rows with icon, name, size, modified, kind.
- Previewer: dark lightbox dialog for images/video/audio/pdf/text (text: editable with save).

### Settings (see settings.webp)
- Title "Settings" top-left.
- Left column (~440px): device preview card (mini screenshot-ish render of the desktop
  using current wallpaper, radius 22px) with round avatar overlapping bottom-left;
  device name below (first word white, second word `--text-2`, 34px/600);
  info card with rows Running (Hublo version) / Device / Local IP / Uptime (label `--text-2`,
  value right-aligned); buttons row: Log out, Restart, Shut down (danger text);
  Storage card with "4.47 TB / 12 TB" and progress bar.
- Right column: pill tab bar in a `--surface-1` capsule: All, Account, Storage, System,
  Troubleshoot (TR: Tümü, Hesap, Depolama, Sistem, Sorun giderme); active pill = accent fill;
  search pill right-aligned.
- Grouped row cards (radius 22px, rows separated by 1px `--border`): each row = 40px
  rounded-square accent-gradient icon tile with white glyph, title 17px/500, description
  `--text-2`, trailing control (chevron / select / toggle / wallpaper thumbnails strip).
  Rows: Account (name, password), Wallpaper (thumb strip inline + upload), Widgets,
  Language (select), Accessibility, Storage Manager, Network shares, Docker, Terminal,
  System info, Logs (Troubleshoot), Restart/Shutdown.
- Clicking a chevron row opens a sub-panel (dialog or nested route `/settings/<section>`).

### Live Usage (see `images`)
- Dialog ~860px. Title "Live Usage". Row of 4 stat cards (CPU, Memory, Storage, GPU):
  label 13px text-2, big value 28px/600 tabular, subline (threads / "10.9 GB left"),
  thin progress bar (accent). Cards have `--surface-1`, radius 18px.
- Below: list of apps/containers with icon, name, usage bar + value, `…` menu.
  Live updating via WebSocket.

### Apps window
- Grid of the user's apps (same tiles as desktop) with edit mode (jiggle-free: show
  edit/delete buttons), "+ Add app" tile → dialog: name, URL, icon picker (search
  dashboard-icons by slug with live preview, upload, or URL), category, description,
  health check toggle, link to Docker container (select).
- Second tab "Containers": table/cards of Docker containers with state dot, image, ports,
  start/stop/restart buttons, logs drawer (monospace, auto-scroll).

### Terminal window
- xterm.js full-bleed in the window content panel, dark transparent theme, Inter-free
  monospace font (JetBrains Mono via Google Fonts), reconnect button.

### Login & onboarding
- Wallpaper background, centered glass card, Hublo logo mark, avatar, name,
  password field, accent button. Onboarding = 3-step card flow (language → account →
  device name) with smooth transitions.

## Motion
Framer Motion springs (stiffness ~300, damping ~30). Window open: scale .96→1 + opacity +
y 20→0 from dock direction. Hover on tiles: scale 1.04. Respect `prefers-reduced-motion`.

## Responsive
≤ 768px: windows become full-screen sheets (radius top only), Files sidebar becomes a
drawer, Settings left column stacks above the right column, dock shrinks to 44px icons and
scrolls horizontally if needed. 16px side gutter. No horizontal page scroll.

## i18n
All UI strings through a tiny i18n layer (`tr`, `en`), default `tr`.
