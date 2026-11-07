# Syzer Router

Birden fazla yapay zekâ sağlayıcısını ve hesabını tek masaüstü uygulamasından yönetin.
Codex CLI, Claude Code, OpenCode ve OpenAI/Anthropic uyumlu istemcilerinizi yerel bir geçide bağlayın.

## İndirme ve kurulum

1. [Releases](https://github.com/yasinbalcik/syzer-router/releases) sayfasındaki en yeni kararlı sürümü açın.
2. **Assets** bölümünden `Syzer-Router-Setup-<sürüm>-x64.exe` dosyasını indirin.
3. Kurulumu çalıştırın; ardından masaüstü veya Başlat menüsü kısayolundan **Syzer Router**'ı açın.

Windows 64 bit kurulum paketi Node.js ve npm kurmanızı gerektirmez.
GitHub'ın **Source code** arşivleri geliştiriciler içindir; kurulum dosyası yerine geçmez.
`.blockmap` ve `latest.yml` dosyalarını elle indirmeniz gerekmez; otomatik güncelleme bunları kullanır.

Proje şu anda özel test dönemindedir. Bu dönemde indirme sayfası yalnız depoya erişimi olan
GitHub hesaplarına görünür. Depo herkese açıldığında aynı indirme adresi kullanılacaktır.
Kurulum henüz kod imzalama sertifikası taşımadığından Windows bilinmeyen yayıncı uyarısı gösterebilir.

## İlk kullanım

1. **Sağlayıcılar** bölümünden kullandığınız servisi ekleyin ve kendi API anahtarınızla veya desteklenen OAuth girişiyle hesabınızı bağlayın.
2. **Bağlantılar** bölümünden kullanacağınız uygulamayı ve modeli seçin.
3. Bağlantının **Kurulum** ekranındaki yönergeleri uygulayın. Desteklenen CLI'ları seçtiğiniz proje klasöründe buradan başlatabilirsiniz.
4. Gerekirse birden fazla hesabı öncelik sırasıyla seçin veya sağlayıcılar arasında **Yedek zinciri** oluşturun.

Sağlayıcı hesabı, abonelik, bakiye ve model erişimi kullanıcı tarafından sağlanır.
OpenRouter anahtarları eklenirken veya değiştirilirken kimlik sorgusunun ardından `openrouter/free` ile 8 token sınırında gerçek model testi yapılır. Yalnızca başarılı model yanıtı veren anahtarlar kabul edilir; hesapta model kullanımı engelliyse anahtar reddedilir, geçici hatalarda doğrulanamadı sayılır. Test ücretsiz model istek kotasından kullanır. Kayıtlı anahtarlar **Sağlayıcılar → Bu sayfayı kontrol et / Tümünü kontrol et** ile yeniden denetlenebilir; sonuçlar kaydedildiğinde reddedilen anahtarlar yönlendirmede kullanılmaz. Bu test diğer modellere erişimi veya hesap bakiyesini garanti etmez.
Uygulama kapatıldığında yerel geçit durur; pencereyi kapatma menüsünden sistem tepsisinde çalıştırmayı seçebilirsiniz.

## Otomatik güncelleme

Kurulu uygulama her açılışta [bu deponun yayımlanmış sürümlerini](https://github.com/yasinbalcik/syzer-router/releases) kontrol eder.
Yeni sürüm bulunursa indirmeden önce sorar. İndirme tamamlandığında yeniden başlatıp kurma seçeneği sunar.
Hesaplar ve ayarlar kurulum klasöründen ayrı tutulur ve güncellemede korunur.
İnternet bağlantısı yoksa uygulama çalışmaya devam eder. **Ayarlar → Uygulama güncellemeleri → Şimdi kontrol et** seçeneği de kullanılabilir.

Herkese açık sürümler için GitHub hesabı veya erişim anahtarı gerekmez.
Özel test döneminde, depoya erişimi olan hesabınızdan yalnız bu depo için **Contents: Read-only**
izinli bir fine-grained GitHub anahtarı oluşturup **Ayarlar → Uygulama güncellemeleri** alanına kaydedin.
Depo public olduğunda bu sürüm ve sonrasındaki kurulumlar anahtarsız kontrolü kullanır.

## Özellikler

- Birden fazla sağlayıcı, API anahtarı ve desteklenen OAuth hesapları.
- [Gemini Web köprüsü](docs/gemini-web-bridge/README.md): Chrome/Edge'deki mevcut Gemini üyeliğini deneysel sağlayıcı olarak bağlama.
- Hesap önceliği, kota/limit durumunda hesap geçişi ve yedek model zincirleri.
- OpenAI Chat Completions, Responses ve Anthropic Messages uyumlu yerel geçit.
- Bağlantıya özel anahtarlar, cihaz erişimi, yerel ağdan yönetim ve model kullanımı.
- Kullanım analizi, güvenli teşhis kayıtları, kota bildirimleri ve şifreli yedekleme.

## Belgeler ve destek

- [Kullanım kılavuzu](docs/usage.md)
- [Yerel veriler ve gizlilik](PRIVACY.md)
- [Sürüm geçmişi](CHANGELOG.md)
- [Kaynak kodundan çalıştırma ve katkı](CONTRIBUTING.md)
- [Geliştiriciler için sürüm yayımlama](docs/releases.md)

Hata bildirirken uygulama sürümünü, Windows sürümünü ve sorunun tekrar adımlarını
[Issues](https://github.com/yasinbalcik/syzer-router/issues) bölümüne ekleyin.
API anahtarlarını, OAuth tokenlarını, paylaşım bağlantılarını veya kişisel veri klasörünüzü paylaşmayın.
