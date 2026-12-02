# Syzer Router

Birden fazla yapay zekâ sağlayıcısını ve hesabını tek masaüstü uygulamasından yönetin.
Codex CLI, Claude Code, OpenCode ve OpenAI/Anthropic uyumlu istemcilerinizi yerel bir geçide bağlayın.

[Windows x64 kurulumu](https://github.com/yasinbalcik/syzer-router/releases/latest) · [Kullanım kılavuzu](docs/usage.md) · [MIT lisansı](LICENSE)

## İndirme ve kurulum

1. [Releases](https://github.com/yasinbalcik/syzer-router/releases) sayfasındaki en yeni kararlı sürümü açın.
2. **Assets** bölümünden `Syzer-Router-Setup-<sürüm>-x64.exe` dosyasını indirin.
3. Kurulumu çalıştırın; ardından masaüstü veya Başlat menüsü kısayolundan **Syzer Router**'ı açın.

Windows 64 bit kurulum paketi Node.js ve npm kurmanızı gerektirmez.
GitHub'ın **Source code** arşivleri geliştiriciler içindir; kurulum dosyası yerine geçmez.
`.blockmap` ve `latest.yml` dosyalarını elle indirmeniz gerekmez; otomatik güncelleme bunları kullanır.

Kaynak kodu ve Windows kurulum paketleri herkese açıktır. İndirmek için GitHub hesabı veya erişim anahtarı gerekmez.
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
Özel test döneminde kaydedilmiş erişim anahtarları artık gerekli değildir; Ayarlar bölümünden kaldırılabilir.

## Özellikler

- Birden fazla sağlayıcı, API anahtarı ve desteklenen OAuth hesapları.
- [ZCode ve OpenCode Go OAuth](docs/coding-oauth.md): tarayıcıdan hesap bağlama, ZCode proje tokenı ve OpenCode Go oturum yenileme.
- [Grok, Kimi, ZCode ve OpenCode Go kullanım sorguları](docs/provider-usage.md): dönemsel kota, kalan yüzde ve sağlayıcının bildirdiği sıfırlanma zamanları.
- [Gemini Web köprüsü](docs/gemini-web-bridge/README.md): Chrome/Edge'deki mevcut Gemini üyeliğini deneysel sağlayıcı olarak bağlama.
- Hesap önceliği, kota/limit durumunda hesap geçişi ve yedek model zincirleri.
- OpenAI Chat Completions, Responses, Anthropic Messages ve Gemini API uyumlu yerel geçit. Gemini çıkışı Gemini API ve Google OAuth modellerinde kullanılabilir.
- Bağlantıya özel anahtarlar, cihaz erişimi, yerel ağdan yönetim ve model kullanımı.
- Kullanım analizi, güvenli teşhis kayıtları, kota bildirimleri ve şifreli yedekleme.
- [Hesap kapasitesi ve public paylaşım](docs/capacity-public-sharing/README.md): kalıcı yerel ölçüm arşivi, hesap türü/model karşılaştırması, süre/bütçe kontrollü sohbet ve API, Cloudflare Quick / ngrok tünelleri.

## Belgeler ve destek

Syzer Router [MIT lisansı](LICENSE) ile dağıtılır. Üçüncü taraf sağlayıcıların abonelikleri ve hizmet koşulları kendi servislerine aittir.

- [Kullanım kılavuzu](docs/usage.md)
- [Yerel veriler ve gizlilik](PRIVACY.md)
- [Sürüm geçmişi](CHANGELOG.md)
- [Kaynak kodundan çalıştırma ve katkı](CONTRIBUTING.md)
- [Geliştiriciler için sürüm yayımlama](docs/releases.md)

Hata bildirirken uygulama sürümünü, Windows sürümünü ve sorunun tekrar adımlarını
[Issues](https://github.com/yasinbalcik/syzer-router/issues) bölümüne ekleyin.
API anahtarlarını, OAuth tokenlarını, paylaşım bağlantılarını veya kişisel veri klasörünüzü paylaşmayın.
