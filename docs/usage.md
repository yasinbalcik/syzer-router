# Kullanım kılavuzu

## Çalışma alanı

Ana ekran, kayıtlı bağlantıları çalışma alanları olarak gösterir. Üstte bir çalışma alanı seçin; uygulaması, modeli, proje klasörü, hesap havuzu ve kullanım özeti aynı ekranda görünür. Eski bağlantılar ayrıca taşıma gerektirmeden burada yer alır.

- **Düzenle:** çalışma alanı adını, uygulamasını ve proje klasörünü kaydeder. Klasörü kaydetmek uygulamayı başlatmaz; **Çalışmaya başla** seçilen klasörde başlatır. Uygulamayı değiştirdiğinizde önceki CLI tercihi kullanılmaz.
- **Hesap okları:** yalnız o bağlantının aynı sağlayıcıdaki hesap sırasını kaydeder. Otomatik havuzda elle sıralama yapmak mevcut hesapları açık bir listeye dönüştürür; sonradan eklenen hesapları havuza katmak için **Model ve hesaplar** bölümünden tüm etkin hesaplara dönebilirsiniz. Dinamik yönlendirmede oklar kapalıdır.
- **Model ve hesaplar:** mevcut model, hesap seçimi ve yönlendirme stratejisi düzenleyicisini açar. Sağlayıcılar arası model sırası **Yedek zincirleri** bölümünden yönetilir; hesap okları bu sırayı değiştirmez.
- **Hesaplar ve kullanım:** sağlayıcının etkin hesaplarında bildirilen en düşük kalan kotayı gösterir. Eski veri ayrıca işaretlenir; bilinmeyen kullanım tahmin edilmez. Hesap ayrıntısına girip tek hesap sorgulayabilir veya **Kullanımı yenile** ile tüm hesapları sorgulayabilirsiniz.

Web yönetiminde aynı çalışma alanı düzeni kullanılır; **Sohbeti aç** tarayıcıdan kullanımı açar. Yerel CLI başlatma ve klasör seçme masaüstü uygulamasındadır. Arayüzdeki hareketler sistemin azaltılmış hareket tercihine uyar.

## Kullanım
1. **Sağlayıcılar:** Claude (Anthropic API), Codex (OpenAI API, Responses: gpt-5-codex vb.), OpenAI sohbet modelleri, Grok (xAI API), Gemini, DeepSeek, OpenRouter, NVIDIA, Groq, Mistral veya özel (OpenAI/Anthropic uyumlu) bir uç nokta ekleyin; her birine istediğiniz kadar API anahtarı ekleyin. Anahtar bakiyesi/limiti bitince sıradaki anahtara geçilir. DeepSeek ve OpenRouter için bakiye gösterilir.
2. **Combo'lar:** Yedek zinciri tanımlayın: `deepseek/deepseek-chat` → `openrouter/...`. Combo adı bir model adı gibi kullanılır.
3. **Bağlantılar:** Her agent/CLI için ayrı adres açın (`http://127.0.0.1:20138/c/agent1/v1`). Sağlayıcıyı seçtikten sonra **Hesap kullanımı** alanında tüm etkin hesapları otomatik kullanabilir veya **Hesapları ben seçip sıralayayım** seçeneğiyle birden fazla hesabı işaretleyip ↑ / ↓ ile öncelik verebilirsiniz. Kota/bakiye/limit hatasında sıradaki uygun hesaba geçilir; seçilmeyen hesaplar kullanılmaz. Limit bekleme süresi dolunca hesap yeniden denenir. Tek hesap seçimi ve eski sabit hesaplar korunur. Bu ayar API anahtarı ve OAuth ile bağlanan tüm sağlayıcılarda ortaktır. Her bağlantının ayrıca kendi modeli, model eşlemeleri ve isteğe bağlı geçit anahtarı bulunur.
4. **Kurulum → Başlat:** Windows'ta Codex CLI, Claude Code veya OpenCode'u seçin; **Proje klasörü seç** ile çalışacağınız klasörü belirleyip **Başlat** düğmesine basın. Seçili bağlantı profiliyle ayrı bir terminal açılır; CLI kurulu ve Syzer Router açık olmalıdır. OpenCode ayarı [oturum ortamına](https://docs.opencode.ai/docs/config/#precedence-order) aktarılır, projenize JSON kopyalamanız gerekmez. Profil dosyaları uygulamanın veri klasöründe (`clients/…`) tutulur. Cursor ve Hermes için elle kurulum bilgileri, diğer uygulamalar için de üretilen dosyalar **Profil dosyaları ve elle kurulum** altında bulunur.

Windows Codex profilleri, uzun `CODEX_HOME` yollarının daemon soket sınırına takılmasını önlemek için [desteklenen `--no-daemon` seçeneğiyle](https://learn.chatgpt.com/docs/developer-commands?surface=cli) başlatılır. Mevcut profil ve geçmiş aynı klasörde kalır. Hem uygulamadaki düğme hem `.cmd` başlatıcısı etkileşimli konsol için `TERM=xterm-256color` ayarını kullanır.

| Uç nokta | Kim kullanır |
|---|---|
| `/c/{bağlantı}/v1/chat/completions` | Hermes, OpenCode, Cursor, Cline… |
| `/c/{bağlantı}/v1/responses` | Codex CLI |
| `/c/{bağlantı}/v1/messages` | Claude Code |

Hermes: Custom endpoint → Base URL `http://127.0.0.1:20138/c/hermes/v1`, anahtar: Ayarlar'daki genel anahtar (veya bağlantıya özel anahtar).

## Yerel ağdan web ve model kullanımı
**Gateway çıktısı:** Yeni bağlantıdaki **Uygulama / Gateway çıktı biçimi** alanından **OpenAI uyumlu Gateway** veya **Anthropic uyumlu Gateway** seçebilirsiniz. Mevcut bağlantıların **Kurulum** ekranında da bu iki seçenek bulunur. Sağlayıcı modeli ve hesap havuzu aynı şekilde seçilir; Gateway kullanımı terminal veya CLI kurulumu gerektirmez.

Gateway ekranında bu bilgisayarın ya da yerel ağın adresini seçip **Base URL**, bağlantıya özel **API anahtarı**, **Model** ve tam uç nokta adreslerini kopyalayın. OpenAI çıktısı Chat Completions (`/v1/chat/completions`) ve Responses (`/v1/responses`), Anthropic çıktısı Messages (`/v1/messages`) biçimindedir. Anthropic Base URL `/v1` içermez; SDK bu parçayı kendisi ekler. Tam istek URL'si isteyen istemcilerde Messages uç noktası kullanılır. Ekrandaki örnek HTTP istekleri ve bağlantı bilgileri JSON olarak kopyalanabilir. Seçim, dışarı verilen kurulum biçimidir; aynı bağlantı her iki protokolden de istek kabul eder ve sağlayıcı yanıtlarını uygun biçime çevirir. Hesap geçişleri ve yedek zincirleri korunur.

1. Programı başlatın. **Ayarlar → Yerel ağ erişimi** seçeneğini açın. Ayar hemen uygulanır, yeniden başlatma gerekmez.
2. Ayarlarda gösterilen **Yerel ağ web adresini** aynı Wi-Fi/Ethernet ağındaki cihazın tarayıcısında açın (ör. `http://192.168.1.2:20138`). Birden fazla ağ kartı varsa erişebildiğiniz adresi seçin.
3. Yönetim için **Web yönetim anahtarını** masaüstünden kopyalayıp tarayıcıdaki giriş alanına yapıştırın. Sağlayıcıları, hesapları, bağlantıları, zincirleri ve kullanım raporlarını buradan yönetebilirsiniz. OAuth girişi, terminal başlatma ve yerel klasör işlemleri masaüstünde yapılır.
4. Yalnız model kullandırmak için **Bağlantılar → Web / LAN paylaş** düğmesini kullanın. Sohbet bağlantısı otomatik olarak bağlantıya özel bir anahtar içerir; genel API veya yönetim anahtarınız paylaşılmaz. Linki alan cihaz model seçip tarayıcıdan sohbet edebilir. Sohbet yalnız o sekmenin belleğinde tutulur. Anahtar URL parçasından okunduktan sonra adres çubuğundan temizlenir.
5. Diğer cihazdaki OpenAI/Anthropic uyumlu uygulamalarda paylaşım ekranındaki **API adresini** ve **Bağlantı API anahtarını** kullanın. Paylaşımı iptal etmek için bağlantının anahtarını değiştirin veya bağlantıyı silin. LAN seçeneğini kapatmak tüm uzak cihazların yeni isteklerini engeller.

Program tepside açık kalabilir; tamamen kapatıldığında veya bilgisayar uyuduğunda erişim durur. Bağlanamıyorsanız Windows Güvenlik Duvarı'nda **özel ağ** için TCP 20138'e (veya `SYZER_PORT` değerine) izin verin; misafir Wi-Fi istemci izolasyonu cihazların haberleşmesini engelleyebilir.

**Özel sağlayıcılar:** Aynı görünen adla farklı API adreslerine birden fazla OpenAI veya Anthropic uyumlu özel sağlayıcı eklenebilir. Kimlikler otomatik ayrılır; sağlayıcı kartlarında API adresi gösterilir. Önceden eklenen sağlayıcıların kimlikleri ve bağlantıları korunur.

## Cihazlar, trafik ve yedekleme

- **Cihazlar:** Her bilgisayar/uygulama için izinli bağlantıları seçin. Yeni anahtar yalnız oluşturulduğunda gösterilir. Diğer cihazdaki API istemcisinde bu anahtarı kullanın. Düzenleme, erişimi kapatma ve anahtarı kalıcı iptal etme desteklenir. Cihaz başına günlük token ve dakika başına istek sınırı (0 sınırsız), eşzamanlılık ve bekleme kuyruğu belirlenebilir. Kuyruk en fazla120sn bekler. Bildirilen token tüketimi sınırı doldurunca yeni istekler reddedilir; devam eden istekler bütçeyi aşabilir. Token sayısı bildirilmezse tüketim bilinmiyor olarak sayılır. Genel ve bağlantı anahtarları cihaz sınırlarına tabi değildir.
- **Canlı istekler:** Cihaz, bağlantı, model, yönlenen sağlayıcı/hesap, durum, süre ve bilinen token tüketimini gösterir. Son200istek saklanır; mesaj içerikleri kaydedilmez.
- **Kurulum sihirbazı:** Harness veya OpenAI/Anthropic uyumlu uygulamayı seçin. Adres/model/anahtar bilgilerini alın; ağ, anahtar izni ve model yanıtını kontrol edin. Kontrol küçük bir gerçek model isteği yapar. Başka cihazın ağ erişimini o cihazdan ayrıca deneyin.
- **Yönlendirme:** Bağlantı düzenleyicisinde öncelik sırası, geçmiş yanıtlara göre en hızlı hesap, bildirilen kalan kotası en yüksek hesap veya kullanım sayısına göre dengeli dağıtım seçilir. Seçili hesap havuzu ve limitteki hesaplara geçiş korunur.
- **Yedekleme:** En az12karakter parolayla AES-GCM şifreli dosya indirin. Aynı parola ile başka bilgisayarda geri yüklenebilir; hesap bilgileri hedef anahtar deposunda tekrar şifrelenir. Geri yükleme mevcut ayarları değiştirir ve önce yerel şifreli kayıt kopyası oluşturur. Hedef web yönetim anahtarı ve LAN tercihi korunur. Aktif istekler tamamlanmadan geri yükleme yapılmaz.

Doğrulama: `npm test`, `npm run test:ui`, `npm run test:experience`, `npm run test:web`, `npm run test:expansion`.

## Güvenlik ayrıntıları
## Toplu API anahtarları ve Codex kotası

API anahtarlı sağlayıcılarda **Toplu anahtar ekle** ile en fazla100anahtarı tek işlemde ekleyebilirsiniz. Her satıra bir anahtar veya `Ad | anahtar` yazın. Tekrarlanan ve sağlayıcıda zaten kayıtlı anahtarlar atlanır. Geçersiz satır varsa hiçbir hesap eklenmez. Anahtarlar şifreli kaydedilir; eklenen/atlanan sayı gösterilir. Bakiyeler için mevcut Kullanım / tüm bakiyeleri sorgulama işlevlerini kullanabilirsiniz. OAuth sağlayıcıları toplu API anahtarı kabul etmez.

Codex OAuth kota bilgisi model isteği tamamlandıktan yaklaşık2saniye sonra yenilenir; yoğun isteklerde hesap başına en sık30saniyede bir sorgulanır. Bu davranış headless modda da çalışır. Sağlayıcının429bekleme süresi korunur. Kota, sağlayıcının bildirdiği yüzdedir; yerel token sayısından düşülmez. Sağlayıcı hâlâ0kullanım bildiriyorsa kalan100görünür. Küçük değişiklikler yüzdelerde bir ondalıkla gösterilir. Son başarılı ölçüm hata halinde korunur ve hata görünür.

## Güvenlik ayrıntıları
- Sunucu IPv4 arayüzlerini dinler; varsayılan olarak yalnız yerel bilgisayarın istekleri kabul edilir. Uzak cihazlara erişim LAN seçeneğiyle açılır; socket adresi, Host ve tarayıcı Origin başlıkları doğrulanır.
- Web yönetimi ayrı bir anahtar ister; bağlantı anahtarları yönetim API'sine erişemez. HTTP erişimini güvendiğiniz yerel ağlarda kullanın. Yönetim anahtarı tarayıcı sekmesinin oturum deposunda tutulur; **Web oturumunu kapat** ile temizlenir. İnternete port yönlendirmesi yapmayın.
- Sağlayıcı API anahtarları Windows'ta DPAPI ile (diğer sistemlerde AES-256-GCM) şifrelenir, arayüzde gösterilmez.
- Port: `SYZER_PORT`, veri klasörü: `SYZER_DATA_DIR` ortam değişkenleriyle değiştirilir.

## OAuth hesapları
Hesap satırındaki **Not ekle…** alanından hesaba özel not kaydedebilir, düzenleyebilir veya boş bırakarak silebilirsiniz.

**Sağlayıcı ekle** listesinden OAuth şablonunu seçin; API anahtarlı sağlayıcılar ayrıca kullanılabilir.

- **Kimi Code (OAuth):** Hesabınızın **Global · kimi.ai** veya **Çin · kimi.com** bölgesini seçin.
  **OAuth ile giriş** düğmesi tarayıcıyı açar; gösterilen cihaz kodunu tarayıcıda onaylayın.
  Kod uygulamada görünür ve kopyalanabilir. Kimi Code erişimi olan hesap gerekir. Erişim ve yenileme
  tokenları şifreli saklanır; bölgeye ait sunucuda otomatik yenilenir. Modelin servisten bildirilen
  protokolüne göre Chat Completions, Responses veya Anthropic Messages kullanılır.
- **GitHub Copilot (OAuth):** **OAuth ile giriş** düğmesine basın, GitHub hesabınızı açın ve cihaz
  kodunu onaylayın. Copilot planı veya kurum izni gerekir. GitHub hesabı doğrulandıktan sonra ayrı
  Copilot model erişim tokenı alınır; bu adım başarısızsa hesap hazır olarak kaydedilmez.
  GitHub tokenı model sunucusuna gönderilmez; model tokenı süresi dolunca GitHub oturumundan yenilenir.
  **Modeller** Copilot kataloğunu, **Sorgula** servisin döndürdüğü kota bilgisini getirir.

Cihaz kodu girişlerinde tarayıcıdan yerel callback beklenmez. Onay düzenli sorgulanır; `slow_down`
yanıtında sorgu aralığı artırılır. Pencereyi kapatmak sorgulamayı iptal eder; geç dönen cevap hesap kaydetmez.

- **Codex (ChatGPT OAuth):** Sağlayıcıyı ekleyip **Continue with ChatGPT** düğmesine basın.
  Tarayıcıda hesabınızı seçin. Codex CLI OAuth sözleşmesi kullanılır: `/oauth/authorize`,
  `/oauth/token`, PKCE ve `http://127.0.0.1:1455/auth/callback` (port doluysa 1457).
  Abonelik istekleri `https://chatgpt.com/backend-api/codex` adresine, hesaba ait çalışma alanı
  başlığıyla gönderilir. Genel SIWC API kaydıyla Codex CLI oturumu birbirine karıştırılmaz.
  Uygun hesap/plan ve servis erişimi gerekir. Hesaba açık modeller **Modeller** düğmesiyle alınır.
- **Claude (OAuth):** Client ID veya adres girmeniz gerekmez. **OAuth ile giriş** düğmesiyle
  tarayıcıda hesabınızı açın. Tarayıcının gösterdiği kodu (veya dönüş adresini) uygulamanın
  **Giriş kodu** alanına yapıştırıp **Girişi tamamla** düğmesine basın. PKCE doğrulaması ve JSON
  token değişimi kullanılır. Model erişimi sağlayıcının hesap ve uygulama izinlerine bağlıdır.
- **Grok (OAuth):** **OAuth ile giriş** düğmesi tarayıcıda Grok girişini açar; dönüş otomatik alınır.
  Client ID ve adresler hazırdır. Grok Build erişimi olan hesap gerekir. OAuth istekleri
  `cli-chat-proxy.grok.com/v1` adresine Responses formatıyla gider; xAI API anahtarlı sağlayıcı ayrıca kullanılabilir.
- **DeepSeek (Hesap girişi · OAuth):** **OAuth ile giriş** düğmesiyle DeepSeek Platform hesabınızı bağlayın.
  Resmi DeepSeek Harness hesap akışı kullanılır: sunucudan giriş başlatma, PKCE, `/oauth/callback`
  dönüşü ve tek kullanımlık kod değişimi. Hesap oturumu API anahtarından ayrı ve şifreli saklanır;
  model isteklerine `x-dsh-auth-token` başlığıyla eklenir. Oturum sona ererse **Yeniden giriş** kullanılır;
  bu hesap türünde otomatik refresh-token akışı yoktur. Hesabın API erişimi ve bakiyesi geçerlidir.
  **Sorgula** bakiye bilgisini alır; yüklenen bakiye ve promosyon cüzdanları ayrı tutulur.
  Mevcut **DeepSeek** şablonu API anahtarıyla kullanılmaya devam eder.
- **Antigravity (Google OAuth):** Ayrı Google istemcisi ve Antigravity Code Assist servisi kullanılır.
  Giriş portu `51121`, dönüş adresi `http://localhost:51121/oauth-callback` olur.
  **Google ile giriş** düğmesiyle hesabınızı bağlayın. Hesabın Antigravity erişimi ve gerekli resmi hesap
  kurulumunun tamamlanmış olması gerekir; uygulama gösterilen yeni koşulları sizin yerinize kabul etmez.

Google tokenları ve keşfedilen proje bilgisi hesapla birlikte şifreli saklanır; yenileme sırasında proje korunur.
Gemini modelleri **Antigravity → Modeller** üzerinden seçilir; ayrı Gemini CLI sağlayıcısı sunulmaz.
**Modeller** hesabın servis kataloğunu getirir; bir modelin listede görünmesi hesapta erişim garantisi değildir.
**Sorgula** mevcut model kotalarını alır; hesap satırı dönen en düşük kalan oranı gösterir.
Google projesi bulunamazsa sahte bir proje atanmaz; giriş hatası proje veya hesap kurulumunu belirtir.
- Önceki sürümden kalan, henüz hesap eklenmemiş Codex/Claude/Grok OAuth sağlayıcıları açılışta hazır
  giriş yapılarına güncellenir. Hesap içeren özel yapılandırmalar korunur.

**Codex token hatası:** Hata mesajı HTTP durumunu ve tanınan OAuth hata kodunu gösterir;
tokenlar ve sunucunun açıklama metinleri gösterilmez. `invalid_grant` durumunda yeni giriş başlatın.
Yeni PKCE/state ve giriş kodu kullanılır. Eski SIWC hesabı bulunan kayıtların giriş sözleşmesi korunur.
Eski callback sekmesini yenilemek aynı kodu tekrar kullanacağından çözüm değildir.

Her OAuth sağlayıcısına birden fazla hesap bağlanabilir. Tokenlar şifreli saklanır; yenilemeyi destekleyen
sağlayıcılarda süre bitimine yakın, aynı hesap için tek yenileme isteğiyle yenilenir. Süresi dolan ve yenilenemeyen hesap yerine
havuzdaki sıradaki hesap denenir. **Yeniden giriş** mevcut hesap kaydını günceller.
Giriş penceresini kapatmak bekleyen işlemi iptal eder; girişler beş dakikada zaman aşımına uğrar.
**Sil** yerel kimlik bilgilerini kaldırır; sağlayıcıdaki izni kaldırmak için sağlayıcının bağlı uygulama
ayarlarını da kullanın. ChatGPT kullanımını [ChatGPT Settings → Usage](https://chatgpt.com/settings/usage)
üzerinden görebilirsiniz.

Teknik kaynaklar: [Codex kimlik doğrulama](https://developers.openai.com/codex/auth),
[ChatGPT OAuth kayıt ve giriş](https://developers.openai.com/siwc/token-sharing-open-source/sign-in),
[token yenileme](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions),
[model ve API erişimi](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference),
[Claude hesap girişi](https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account),
[Grok Build](https://docs.x.ai/build/overview).
DeepSeek kaynağı: [Resmi Harness hesap giriş protokolü](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/credentials/deepseek-account-platform).
Kimi ve GitHub kaynakları: [Kimi Code giriş](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html),
[GitHub Copilot giriş](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli).
Google kaynakları: [Gemini CLI giriş kurulumu](https://geminicli.com/docs/get-started/authentication/),
[Antigravity giriş kurulumu](https://antigravity.google/docs/install?tab=cli).
[Google’ın Gemini CLI → Antigravity geçiş duyurusu](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/).

## Test
`npm test` (sahte sağlayıcıya karşı: anahtar geçişi, combo, format çevirileri, araç çağrıları, şifreleme,
CLI profilleri; OAuth PKCE/state, imzalı Codex kimliği, token yenileme ve hesap geçişi).
`npm run test:ui` gizli Electron penceresinde hazır şablonları, IPC'yi ve Claude kod girişini doğrular.
Testler canlı abonelik hesaplarıyla giriş yapmaz; sağlayıcının hesabınıza tanıdığı erişim tarayıcı girişiyle doğrulanır.

## Durum, testler ve bildirimler

- **Genel bakış / Bağlantılar:** Son gerçekten kullanılan hesap, sağlayıcı ve model; uygun hesap sayısı, bekleme süreleri ve sağlayıcının son bildirdiği kota görüntülenir. Ekran beş saniyede bir güncellenir; açık formlar korunur. 15 dakikadan eski kota güncelmiş gibi gösterilmez.
- **Bağlantıyı test et:** Yerel geçidi ve hesap/model yönlendirmesini doğrular, ardından küçük bir gerçek model isteği gönderir. Sonuç adım adım ve bağlantı kartında saklanır. Bu işlem seçilen hesabın normal kullanımına dahildir.
- **Etkinlik:** Son 200 hesap/model geçişi, limit olayı, test ve başlatma kaydı yerel şifreli depoda tutulur. İstek metinleri, yanıt içerikleri ve kimlik bilgileri etkinlik kaydına eklenmez. İçerik akışı başladıktan sonraki hatalarda istek otomatik tekrarlanmaz.
- **Başlat:** Başarılı başlatmadan sonra uygulama ve proje klasörü hatırlanır. Karttaki Başlat düğmesi sonraki kullanımda son projeyi doğrudan açar. Kurulum üzerinden farklı bir proje seçilebilir.
- **Yedek zincirleri:** Sağlayıcı ve model satırları eklenebilir, kaldırılabilir ve ↑ / ↓ ile sıralanabilir. Bağlantı düzenleyicisinde **Yedek zinciri (Combo)** seçerek zinciri listeden bağlayın.
- **Ayarlar → Kota bildirimleri:** Varsayılan eşik kalan %20'dir; 1–99 arasında değiştirilebilir veya bildirimler kapatılabilir. Güncel, sağlayıcı tarafından bildirilen yüzdeler kullanılır; bilinmeyen oranlar tahmin edilmez. Eşik geçişleri ve yeni reset dönemleri için tek bildirim oluşturulur. Etkinlik kaydı uygulamada, desteklenen sistemlerde bildirim de işletim sisteminde görünür.

`npm run test:experience` bu akışları gerçek renderer/preload üzerinden, sahte IPC verileriyle doğrular; 900, 1180 ve 1440 piksel genişliklerde taşma ve modal kontrolleri yapar. `SYZER_EXPERIENCE_PREVIEW` bir klasöre ayarlanırsa koyu arayüz önizlemeleri oluşturulur.

## Kullanım analizi ve otomatik teşhis

**Kullanım analizi** sayfasında 7 / 30 günlük dönemi seçebilir, bir güne tıklayabilir ve bağlantı filtresi uygulayabilirsiniz. Sağlayıcı, model ve hesap karşılaştırmaları; istek, başarı, hata, iptal, bildirilen token ve başarılı isteklerin ortalama işlenme süresini gösterir. Günler Europe/Istanbul saat dilimine göre ayrılır. Hesap/model yedek denemeleri tek kullanıcı isteğini çoğaltmaz; iptaller hata oranına dahil değildir. `/models` sorguları ve yetkisiz trafik bu ölçümlere dahil edilmez.

Token bilgisi yoksa veya eksikse ölçülmüş sıfır olarak gösterilmez. Yalnızca tam raporlanan input/output değerleri toplanır; kaç istekte bu verinin bulunduğu ayrıca görünür. Günlük ölçüm geçmişi bu sürümden itibaren oluşur; eski toplam sayaçlardan geçmiş günler uydurulmaz. Son 90 gün ve en fazla 5.000 günlük bağlantı/sağlayıcı/model/hesap özeti saklanır. İstek metinleri, model yanıtları ve anahtarlar bu kayıtlara eklenmez.

**Teşhis** sayfası oturum süresi, hesap doğrulama, model erişimi, kota/bakiye, istek limiti, sağlayıcı yoğunluğu, ağ, zaman aşımı ve yapılandırma hatalarını güvenli başlık ve çözüm adımlarıyla gösterir. Aynı açık sorun tekrarlandığında sayacı artar. Aynı bağlantı, hesap ve model daha sonra başarılı olduğunda sorun düzelmiş olarak işaretlenir; yedek hesabın çalışması asıl hesabın sorununu gizlemez. Son 100 teşhis tutulur. Ham sunucu hata metni, istek veya yanıt içeriği teşhis kayıtlarına eklenmez.
