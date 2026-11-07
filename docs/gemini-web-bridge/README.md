# Gemini Web köprüsü (deneysel)

Bu sağlayıcı, açık Chrome/Edge Gemini oturumunuzu yerel Syzer API'sine bağlar. Google API anahtarı veya Antigravity erişimi kullanmaz. Google çerezleri ve parolaları tarayıcıdan çıkarılmaz. Web sitesinin sunduğu model ve üyelik sınırları geçerlidir; Argon erişimi oluşturmaz.

## Kurulum

1. Syzer Router'ı tamamen kapatıp `Baslat.cmd` ile yeniden açın.
2. **Sağlayıcı ekle → Google / Gemini → Gemini Web · Deneysel tarayıcı köprüsü** seçin.
3. Sağlayıcı kartındaki **Tarayıcıyı eşleştir** düğmesini açın. **Eklenti klasörünü aç** ile klasöre ulaşın. Kaynak koddan çalıştırıyorsanız klasör `browser-extension/gemini-web` konumundadır. Kurulu uygulama eklentiyi kendi `resources/gemini-web-bridge` klasöründe taşır.
4. Chrome'da `chrome://extensions`, Edge'de `edge://extensions` sayfasını açın. Geliştirici modunu etkinleştirip **Paketlenmemiş öğe yükle** ile bu klasörü seçin. Eklenti kendiliğinden kurulmaz.
5. Syzer ekranında **Eşleştirme oluştur** deyin. Adresi ve yalnız bu kez gösterilen anahtarı eklenti penceresine kopyalayın. Anahtarı paylaşmayın; bilen bir yerel uygulama köprü konuşmalarını okuyup yanıtlayabilir. Genel geçit/web yönetim anahtarınızı buraya girmeyin.
6. Eklentide **Ayrı Gemini sekmesi aç** deyin. Bu sekmede kendi Google hesabınıza giriş yapıp kullanmak istediğiniz modeli seçin. Bu sekmeyi köprüye ayırın; her istek sekmeyi yeni sohbet sayfasına yönlendirir. Mevcut kişisel sohbet sekmeleriniz kullanılmaz.
7. Eklentiyi yeniden açıp **Bağlan** deyin. İsterseniz **Beklenen model etiketi** alanına model düğmesinde görünen adı (ör. `Argon` veya `Pro`) yazın. Etiket bulunamazsa istek gönderilmez. Etiket, Google'ın iç model sürümünün kanıtı değildir.
8. Syzer'da **Modeller** ile listeyi yenileyin. **Bağlantılar** bölümünde model olarak `gemini-web/browser-selected` seçin. Sağlayıcı kimliğini değiştirdiyseniz baştaki kimlik de değişir. **Bağlantıyı test et** küçük bir gerçek Gemini Web isteği gönderir.

## Davranış ve sınırlar

- İstemler ve sonuçlar Syzer'da yalnız bellekte tutulur. Gemini web hesabınızdaki sohbet geçmişine Google tarafından kaydedilebilir. Konuşmanın system/developer mesajları, geçmişi ve araç sonuçları Google'a bir metin istemi olarak gönderilir.
- Her eşleştirmede bir istek çalışır, en fazla dört iş bekleyebilir (çalışan dahil). Zaman aşımı 180 saniyedir. Gönderilmiş istemler otomatik tekrarlanmaz.
- İstemci isteği iptal ettiğinde veya eşleştirme kapatıldığında eklenti durdurma düğmesine basmayı dener. Sekme/eklenti kapanırsa web üretiminin durduğu garanti edilemez.
- İlk sürüm yalnız metin destekler. API'nin `tools` tanımları metin üzerinden deneysel bir JSON protokolüne çevrilir; bu, Gemini Web'in yerel function-calling desteği değildir. Yanlış araç adları/bozuk çağrılar hata verir. CLI'ların tüm araçlarıyla uyumluluk garanti edilmez.
- Araç yanıtı tek bir `json` kod bloğunda üretilmelidir. Düz Markdown paragrafındaki JSON, tırnak kaçışlarını ve Python'daki `__file__` gibi adları değiştirebildiğinden çalıştırılmaz. Bozuk araç JSON'u normal sohbet cevabı sayılmaz ve tahminle onarılmaz. Bu biçim güncellemesi için Syzer arka planını tamamen kapatıp `Baslat.cmd` ile yeniden açın; eski başarısız araç metinlerinin taşınmaması için Harness'te yeni sohbet başlatın.
- Gerçek token sayısı, kalan kota, sampling ayarları ve `max_tokens` web arayüzünden uygulanamaz/ölçülemez. Kullanım bilinmiyor olarak kaydedilir. Yanıt tamamlandıktan sonra API'ye aktarılır; canlı token akışı yoktur. Resim ve dosya girişleri açıkça reddedilir.
- Giriş/CAPTCHA, üyelik hatası veya Google sayfa değişikliği kullanıcı müdahalesi gerektirir. Eklenti bunları aşmaya çalışmaz.
- Eşleştirmeyi iptal etmek için Syzer'daki tarayıcı hesabını kapatın/silin veya eklentide **Bağlantıyı kes** deyin. Anahtarı kaybederseniz yeni eşleştirme oluşturup eskisini silin.
- Yerel taşıma yalnız loopback adreslerini ve eklenti Origin'lerini kabul eder. LAN paylaşımı açık olsa bile eklenti taşıma uçları LAN'dan kullanılamaz. Ayrı bir API bağlantısını LAN'a açarsanız o bağlantıya izinli istemciler web oturumunu model sağlayıcısı olarak kullanabilir.

## Doğrulama

`node --test test/gemini-web.test.mjs`: gerçek HTTP geçidi, yerel polling, gerçek eklenti worker kodu, eşleştirme yalıtımı, iptal/zaman aşımı ve araç protokolü.

`npm run test:gemini-web`: gerçek Electron arayüzü/IPC ve eklentinin DOM koduyla kontrollü test sayfasında istem gönderme, kod blokları, yanlış model, iptal ve tamamlanmamış yanıt kontrolü.

Bu otomatik testler Google'a bağlanmaz. Gerçek Google oturumu, üyelik ve Argon denemesi kullanıcı eşleştirmesinden sonra ayrıca doğrulanmalıdır. Web arayüzü değişirse `browser-extension/gemini-web/content.js` seçicilerinin güncellenmesi gerekebilir.
