# Sürüm yayımlama

Bu belge geliştiriciler içindir. Uygulamayı kullanmak için [README](../README.md) içindeki kurulum adımlarını izleyin.

## Her uygulama sürümü için Release kaydı

Her dağıtılan güncellemenin benzersiz bir sürümü, Git etiketi, değişiklik notu ve GitHub Release
kaydı bulunmalıdır. Normal geliştirme commitleri ayrı sürüm sayılmaz. Kaynak kodu `main` dalına,
kurulumlar aynı deponun Releases bölümüne gider; `.exe` dosyaları commit edilmez.

1. Değişiklikleri tamamlayın ve testleri çalıştırın.
2. `npm version patch --no-git-tag-version` ile sürümü artırın; özellik sürümlerinde `minor` kullanın.
3. `CHANGELOG.md` dosyasına yeni sürümün kullanıcıya etkisini anlatan bir bölüm ekleyin.
4. Sürüm dosyaları, notlar ve değişiklikleri commit edin.
5. Örneğin sürüm `0.1.2` ise `git tag -a v0.1.2 -m "Syzer Router 0.1.2"` oluşturun.
6. `git push --atomic origin main refs/tags/v0.1.2` ile kodu ve etiketi birlikte gönderin.

Windows release iş akışı sürüm/etiket eşleşmesini ve değişiklik notunu doğrular;
testleri ve gerçek Electron açılış kontrollerini çalıştırır; NSIS paketini oluşturur.
`.exe`, `.blockmap` ve `latest.yml` tek Release'e yüklenir. Dosyalar yüklendikten sonra Release
otomatik yayımlanır ve kurulu uygulamalar bunu sonraki kontrollerinde alabilir.
Depo private iken Release de private kalır; bu işlem deponun görünürlüğünü değiştirmez.

Yayımlanmış bir sürümün etiketini veya dosyalarını değiştirmeyin; düzeltme için yeni sürüm çıkarın.
`latest.yml` ve `.blockmap` dosyalarını silmeyin. Ön sürümler kararlı güncelleme kanalına alınmaz.
GitHub'ın otomatik commit notlarına ek olarak `CHANGELOG.md` içindeki sürüm bölümü yayımlanır.

## Private testten public dağıtıma geçiş

Güncelleme adresi her iki dönemde de `yasinbalcik/syzer-router` deposudur.
0.1.2 ve sonraki uygulamalar önce anahtarsız kontrol yapar; erişilemezse kaydedilmiş özel erişim
anahtarını kullanır. Public olduktan sonra kayıtlı eski anahtar kullanılamasa bile açık sürümler
anahtarsız alınabilir. 0.1.1 kurulumları önce özel erişimle 0.1.2 veya sonrasına güncellenmelidir.

Private testte kullanıcı hesabının depoya erişimi ve yalnız bu depo için **Contents: Read-only**
izinli fine-grained anahtarı gerekir. Geliştiricinin anahtarını kullanıcılara dağıtmayın.
Anahtar Windows hesabına bağlı şifrelenir; kurulum, yedekler veya kaynak koduna girmez.
Actions yalnız geçici `GITHUB_TOKEN` kullanır.

Public geçiş ayrı bir işlemdir. Geçiş öncesinde tüm Git geçmişini, dokümanları, görselleri ve
Release eklerini gözden geçirin. Bir dosyayı son committen silmek eski commitlerdeki kopyalarını silmez.

## Paketleme ve veri koruma

`npm ci` ve `npm run dist:win` ile yerel kurulum üretilebilir. Çıktı `dist/` altındadır.
Paket yalnız uygulama kaynaklarını ve çalışma zamanı bağımlılıklarını içerir.
Kullanıcı verileri, testler, geliştirme notları, ekran görüntüleri, `.env` ve geliştirici anahtarları dahil edilmez.
Varsayılan kullanıcı profili `%APPDATA%/syzer-router/data` olarak korunur; `SYZER_DATA_DIR` desteklenir.
Yeni veri şemaları gerektiğinde yedekli geçiş uygulanmalıdır.

İlk kurulumlar Authenticode sertifikasıyla imzalı değildir. SHA-512 bütünlük kontrolü updater
tarafından yapılır. İmzalı dağıtım için sertifika ve CI imzalama kimlik bilgileri ayrıca tanımlanmalıdır.

`npm test` ve `npm run test:startup` otomatik kontrollerdir. Tam sürümler arası kabul testi için
eski kurulumu yeni yayımlanmış sürüme yükseltip hesapların, bağlantıların ve ayarların korunduğunu doğrulayın.
