# Kaynak kodundan çalıştırma

Geliştirme ortamı için Node.js 22.13 veya üzeri ve npm gerekir. Ölçüm arşivi Node'un yerleşik `node:sqlite` modülünü kullanır.
Gemini Web araç zincirinin Python dosyası yazma/çalıştırma testleri için `python` komutuyla erişilebilen Python 3 de gerekir. Uygulamanın kendisi Python gerektirmez.

```powershell
npm ci
npm start
```

Windows'ta `Kur.cmd` ortamı denetleyip eksikleri kurmayı dener; `Baslat.cmd` uygulamayı açar.
Kurulum `.exe`si kullanan son kullanıcıların bu adımları uygulaması gerekmez.

```powershell
npm test
npm run test:startup
npm run test:gemini-web
npm run dist:win
```

`dist:win`, `dist/` altında Windows x64 kurulumunu ve güncelleme dosyalarını üretir.
Arayüzsüz çalıştırmak için `npm run headless` kullanılabilir.

Kullanıcı profilleri ve kimlik bilgileri test verisi olarak kullanılmamalıdır.
Testler geçici klasörlerde sentetik hesaplarla çalışmalıdır. Geliştirme notları ve ekran
görüntüleri yerel tutulur; dağıtım dokümanlarına gerçek hesap veya ağ bilgisi eklemeyin.

Her dağıtılan güncelleme için [sürüm yayımlama akışını](docs/releases.md) izleyin.
Kullanıcıya görünen değişiklikleri [CHANGELOG](CHANGELOG.md) içinde açıklayın.
