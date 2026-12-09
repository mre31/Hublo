# Hublo — Kapsam (MVP)

Hublo, ev sunucusuna doğrudan (systemd servisi olarak) kurulan, tarayıcıdan erişilen
bir genel yönetim arayüzüdür. Tasarım dili Umbrel OS 2.0'dan ilham alır
ancak isim, logo ve ikonlar Hublo'ya özgüdür.

## Mimari

| Katman | Teknoloji |
|---|---|
| Backend | Rust, axum + tokio, sqlx (SQLite), sysinfo, bollard (Docker), portable-pty, rust-embed |
| Frontend | React + Vite + TypeScript, Tailwind CSS, Framer Motion, TanStack Query, lucide-react |
| Dağıtım | Tek binary (`hublo`), frontend binary içine gömülü; systemd servisi, `hublo` kullanıcısı |
| Port | `8420` (varsayılan) |

```
hublo/
  server/     Rust crate (binary: hublo)
  web/        Vite + React uygulaması (build çıktısı server'a gömülür)
  deploy/     install.sh, hublo.service, polkit kuralları, sudoers, mount helper
  docs/       SCOPE.md, API.md, DESIGN.md
```

## Yetki modeli

Servis `hublo` sistem kullanıcısıyla çalışır, root değil.

| İhtiyaç | Çözüm |
|---|---|
| Docker yönetimi | `hublo` kullanıcısı `docker` grubunda (bu fiilen root eşdeğeridir, kurulumda kullanıcıya bildirilir) |
| Yeniden başlat / kapat | polkit kuralı: `hublo` → `org.freedesktop.login1.reboot`, `power-off` |
| USB disk bağlama | udisks2 + polkit kuralı: `hublo` → `org.freedesktop.udisks2.filesystem-mount*`, `eject-media`, `power-off-drive` |
| SMB/NFS bağlama | `/usr/lib/hublo/hublo-mount` yardımcı script'i + sudoers'ta yalnızca bu script için NOPASSWD; script argümanları sıkı doğrular, sadece `/mnt/hublo/net/<id>` altına bağlar |
| Disk sağlığı (SMART) | `/usr/lib/hublo/hublo-smart` yardımcı script'i + sudoers'ta yalnızca bu script için NOPASSWD; script yalnızca tam disk aygıt adı (`/dev/sdX`, `nvmeXnY`, `mmcblkX`, `vdX`) kabul eder, `smartctl` ile salt okunur okur ve diski uyandırmaz (`-n standby`). smartmontools kurulu değilse arayüz bunu belirtir |
| Dosyalar | Yönetilen kök dizin(ler) `hublo` kullanıcısına ait veya ACL ile erişilebilir (varsayılan `/srv/hublo`) |
| Web terminali | PTY, `hublo` kullanıcısının kabuğuyla açılır (root değil) |

## MVP modülleri

1. **Giriş ve ilk kurulum** — Tek kullanıcı. İlk açılışta onboarding: dil, ad, kullanıcı adı, şifre, cihaz adı. Argon2 hash, HttpOnly session cookie.
2. **Masaüstü (Home)** — Duvar kağıdı, selamlama + saat, widget'lar (CPU, RAM, depolama, ağ), uygulama ızgarası, dock.
3. **Uygulamalar** — Homepage tarzı: ad, URL, ikon (URL / yüklenen görsel / dashboard-icons slug), kategori, açıklama. HTTP sağlık kontrolü (durum + gecikme). Sürükle-bırak sıralama. Opsiyonel olarak bir Docker container'a bağlanır.
4. **Docker** — Container listesi; başlat/durdur/yeniden başlat; canlı log; container başına CPU/RAM.
5. **Files** — Kök konumlarda gezinme, grid/list görünüm, breadcrumb, geri/ileri, yükleme (çoklu, sürükle-bırak), klasör oluştur, yeniden adlandır, taşı/kopyala, çöp kutusu (geri yükle/boşalt), indir, önizleme (görsel, video, ses, metin, PDF), thumbnail, arama, favoriler, son kullanılanlar.
6. **Harici disk ve ağ** — USB/blok cihazları listele, bağla, çıkar; SMB/NFS paylaşımı ekle, bağla, kaldır. Bağlı olanlar Files kenar çubuğunda görünür.
7. **Web terminali** — xterm.js + WebSocket + PTY, yeniden boyutlandırma.
8. **Live Usage** — CPU, RAM, depolama, GPU (varsa) kartları + container başına kullanım listesi, WebSocket ile 2 sn'de bir güncellenir.
9. **Settings** — Sol panel: cihaz önizlemesi, cihaz adı, sürüm, IP, uptime, depolama + Çıkış/Yeniden başlat/Kapat. Sağ: kategori sekmeleri (Tümü, Hesap, Depolama, Sistem, Sorun giderme) + arama; hesap/şifre, duvar kağıdı, widget'lar, dil (TR/EN), erişilebilirlik (yazı boyutu, kontrast), depolama yöneticisi, ağ paylaşımları, sistem bilgisi, loglar.

## Faz 2 (MVP dışı)

App store (compose şablonlarıyla kurulum), çoklu kullanıcı ve yetkiler, bulut depolama, yedekleme/Rewind, bildirimler, otomatik güncelleme.

## Kabul kriterleri

- `cargo build --release` tek binary üretir; binary frontend'i gömülü olarak sunar.
- `deploy/install.sh` temiz bir Fedora/Debian/Ubuntu makinesinde servisi kurar ve başlatır.
- Tüm API uçları `docs/API.md` sözleşmesine uyar; frontend yalnızca bu sözleşmeyi kullanır.
- Arayüz 1280px+ masaüstünde tasarım diline uygun görünür; 390px telefon genişliğinde kullanılabilir.
