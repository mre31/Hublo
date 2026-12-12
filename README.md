# Hublo tanıtım sayfası

Türkçe ve İngilizce içerikli statik Vite projesi. Varsayılan dil İngilizce. Kullanıcının seçimi tarayıcıda saklanır.

## Çalıştırma

Node.js 22.12 veya daha yeni bir sürümle proje dizininde çalıştırın.

```sh
npm ci
npm run dev
```

`npm run build` çıktıyı `dist/` dizinine yazar. Statik bir web sunucusunda bu dizinin içeriğini yayımlayabilirsiniz. Üretim derlemesini yerelde açmak için `npm run preview` kullanın. Sayfa ve demo aynı kaynaktan sunulur. Hublo sunucusu, Docker veya Rust gerekmez.

## Test

```sh
npx playwright install chromium --only-shell
npm test
```

Testler üretim derlemesini dokuz ekran genişliğinde kontrol eder. Dil tercihini, gezinmeyi, ekran seçimini, demoyu, komut kopyalamayı ve sık sorulan soruları doğrular. Özel bir Chromium çalıştırılabilir dosyası için `CHROME_PATH` tanımlanabilir.

## Demoyu yenileme

`public/demo` dizini Hublo v0.3.0 kaynak kodunun örnek verilerle çalışan web arayüzünü içerir. Gerçek bir sunucuya bağlanmaz. İşlemler geçicidir ve uygulama kısayolları yerel ağdaki hizmetleri açmaz. Önizlemeler bu demodan alınır. Normal geliştirme ve derleme sırasında yenileme gerekmez.

Yeni bir Hublo sürümüne geçerken kaynak projenin `web` bağımlılıklarını kurun. Aşağıdaki komutlar için curl, ImageMagick 7 ve Playwright Chromium gerekir.

```sh
npm run refresh-demo -- ../Projects/hublo
npm run capture
npm test
```

Yenileme betiği geçici bir kopyada yönlendirmeyi, dili, simge yollarını ve örnek verileri uyarlar. Ardından `public/demo` çıktısını değiştirir. Hublo deposuna yazmaz. Yeni sürümde `index.html` içindeki sürüm bağlantısını ve kurulum komutlarını da kontrol edin.

## Kaynaklar

- [Hublo](https://github.com/mre31/Hublo) ve [MIT lisansı](public/demo/LICENSE.txt)
- [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons) uygulama simgeleri
- [Manrope](https://fontsource.org/fonts/manrope) yazı tipi ve [Lucide](https://lucide.dev) simgeleri
- [Tasarım kararları ve arka plan görselinin üretim istemi](DESIGN.md)
