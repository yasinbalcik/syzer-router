# Windows kurulumu ve özel GitHub güncellemeleri

Kaynak kodu ve kurulum dosyaları `yasinbalcik/syzer-router` özel deposundadır.
Normal push yalnız testleri çalıştırır. `dist/` ve kurulum dosyaları Git'e eklenmez.

## Yeni sürüm yayımlama

1. `npm version patch --no-git-tag-version` ile sürümü artırın (gerektiğinde minor/major).
2. Değişiklikleri, `package.json` ve `package-lock.json` dahil commit edip `main` dalını gönderin.
3. Sürümle aynı etiketi oluşturun: örneğin `git tag v0.1.1`, ardından `git push origin v0.1.1`.
4. Windows release iş akışı testleri çalıştırır ve NSIS kurulumunu üretir. `.exe`, `.blockmap` ve `latest.yml` aynı **taslak** Release'e yüklenir.
5. Kurulumu deneyin, sürüm notlarını ekleyin ve taslağı yayımlayın. Taslaklar ve ön sürümler normal güncelleme kanalında kullanılmaz.

Her sürüm için yeni etiket kullanın; yayımlanmış sürümün dosyalarını değiştirmeyin.
`latest.yml` ve `.blockmap` dosyalarını silmeyin; güncelleme bunlara ihtiyaç duyar.
İlk kurulum GitHub Releases üzerinden indirilir. Kullanıcının özel depoya erişimi olmalıdır.

## Kullanıcının güncelleme erişimi

GitHub Settings → Developer settings → Personal access tokens → Fine-grained tokens yolundan
yalnız `syzer-router` deposu için **Contents: Read-only** izinli anahtar oluşturun.
Hesabın depoya erişmesi gerekir; erişim anahtarı kendi başına depo izni vermez.
Anahtarı uygulamada Ayarlar → Uygulama güncellemeleri → Erişimi kaydet alanına girin.
Kullanıcılara geliştiricinin anahtarını dağıtmayın. Süresi dolan/iptal edilen anahtarı yenileyin.

Anahtar `userData/update-access.bin` içinde Electron safeStorage ile şifrelenir.
Renderer'a geri verilmez, uygulama yedeklerine ve kurulum paketine dahil edilmez.
Güncelleme ağı yalnız ana süreçte çalışır. Web/LAN arayüzünde güncelleme yetkilendirmesi yoktur.
Uygulamaya veya kaynak koduna PAT/GH_TOKEN gömmeyin. Actions yalnız kendi geçici GITHUB_TOKEN'ını kullanır.

Kurulu Windows uygulaması her süreç açılışında bir kez kontrol eder. Tepsiden pencereyi açmak
yeni kontrol başlatmaz. Ayarlar'daki Şimdi kontrol et isteğe bağlı ek kontroldür.
İnternet/izin hatası uygulamanın açılmasını engellemez; durum Ayarlar'da gösterilir.
Yeni sürüm indirilmeden önce sorulur. İndirme sonrası yeniden başlatıp kurmak için tekrar sorulur;
normal çıkışta sessiz kurulum yapılmaz. Daha sonra seçilirse bir sonraki kontrolde yeniden sunulur.
Kurulum geçidi kısa süreli durdurur; kullanıcı aktif model isteklerini bitirdikten sonra kurmalıdır.

## Yerel paketleme ve veri koruma

`npm ci`, ardından `npm run dist:win` çalıştırın. Çıktı `dist/` klasöründedir.
Paket yalnız `electron/`, `renderer/`, `src/`, uygulama metadatası ve çalışma zamanı bağımlılıklarını içerir.
Testler, yerel veriler, `.env`, GitHub anahtarı ve geliştirici araçları pakete girmez.
NSIS kullanıcı bazlı kurulum, masaüstü ve Başlat menüsü kısayolu oluşturur.

Mevcut `syzer-router` uygulama adı sabittir; varsayılan veri yolu `%APPDATA%/syzer-router/data` olarak
açıkça korunur. Kurulum dizini değişse bile hesaplar bu konumda kalır. `SYZER_DATA_DIR` geçerliliğini korur.
Gelecekte veri şeması değişirse ayrıca yedekli veri geçişi gerekir.

Bu ilk yapılandırmada kod imzalama sertifikası tanımlı değildir. Windows kurulumda bilinmeyen
yayıncı gösterebilir. SHA-512 dosya bütünlüğü kontrolü updater tarafından yapılır; Authenticode
yayıncı doğrulaması için gelecekte sertifika ve CI imzalama kimlik bilgileri eklenmelidir.

## Doğrulama

`npm test` güncelleme akışını sahte updater ile ve uygulamanın mevcut testleriyle doğrular.
`npm run test:startup` gerçek Electron girişini geçici veri klasörüyle sınar.
Tam uçtan uca güncelleme testi için özel depoda iki yayımlanmış sürüm gerekir: eski sürümü kurun,
erişim anahtarını kaydedin, yeni sürümü yayımlayın, uygulamayı yeniden açın ve güncellemeyi kurun.
Hesapları, bağlantıları ve şifreli anahtarı koruduğunu ayrıca kontrol edin.
