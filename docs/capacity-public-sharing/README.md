# Hesap kapasitesi ve internetten paylaşım

## Hesap kapasitesi

**Hesap kapasitesi** sekmesi normal model isteklerinden ve zaten yapılan kota sorgularından
ölçüm üretir. Kapasiteyi doldurmak için ek model isteği gönderilmez.

- Hesap türü sağlayıcının bildirdiği `plan` değerinden alınır. Sağlayıcı bildirmiyorsa
  **Sağlayıcılar → Tür** düğmesinden yedek türü yazın (`free`, `plus`, `pro` gibi).
  Bir isteğin tarihi hesap türü sonradan değişmez.
- Tarih, sağlayıcı, hesap türü, OAuth/API anahtarı, model, hesap ve bağlantı filtreleri vardır.
- Günlük giriş/çıkış token grafiğinde bir güne tıklanabilir. Tablo hesap türü/model bazında
  hesap sayısı, istek, token ve aktif hesap-günü başına ortalamayı gösterir. CSV dışa aktarımı vardır.
- **İstek ayrıntıları → İncele**, atlanan/denenen/seçilen hesapları güvenli nedenlerle gösterir.
  İçerikler ve ham hatalar kaydedilmez. Detaylar 100 kayıtlık sayfalarda görüntülenir.
- Kota dönemleri hesap genelinde değerlendirilir. Model/giriş/bağlantı filtreleri ilgili trafik
  içeren dönemleri seçer; ortak kotadaki diğer tüketimi kapasite hesabından gizlemez.
- Karşılaştırılabilir dönem: başlangıçta sağlayıcı %0 kullanım bildirmiş, sonra %100 kullanım
  gözlenmiş; kapsamı bilinen tek model kullanılmış; başarılı isteklerde token ölçümü tam ve
  hesap türü aynı kalmış olmalıdır. Tablo ortalama, medyan, aralık, hesap ve dönem sayısını gösterir.
- Başlangıcı/tükenişi görülmeyen, çok modelli, kapsamı bilinmeyen, planı değişmiş veya eksik
  tokenlı dönemler ayrı durumla gösterilir. Bunlar tam dönem ortalamasına katılmaz.

Bu, sağlayıcının garanti ettiği kapasite değildir. Syzer dışındaki tüketim, gözlemler arasındaki
değişimler ve sağlayıcının kota ağırlıkları bilinmez. Reset zamanları olmayan sağlayıcılarda dönem
kapasitesi hesaplanmaz; günlük tüketim yine raporlanır. Tokenı bilinmeyen istekler sıfır sayılmaz.

Arşiv `measurements.sqlite` dosyasındadır, kullanıcı silene kadar tutulur. Ekranda en fazla son
366 veri günü, 500 kullanım grubu ve 1.000 kota dönemi gösterilir; bunlar saklama sınırı değildir.
Filtrelerle aralığı daraltın. Eski günlük özetlerden istek/kota detayları geriye dönük üretilmez.
Arşiv şifreli ayar yedeğinden ayrıdır ve bu yedeğe dahil değildir. Dosya ayrıca şifrelenmez;
gizlilik ayrıntıları için [PRIVACY.md](../../PRIVACY.md) belgesine bakın.

## İnternetten paylaşım

1. **İnternetten paylaş → Tünel başlat** ile bir yöntem seçin.
2. İlgili yardımcı programın kurulu olması gerekir. PATH'te bulunmuyorsa tam `.exe` yolunu girin.
3. **Paylaşım oluştur** ile izin verilecek bağlantıyı ve sınırları seçin.
4. Yalnız bir kez gösterilen paylaşım anahtarını, sohbet linkini ve API adresini kopyalayın.

Önce paylaşım oluşturursanız anahtarı saklayın; tüneli açtıktan sonra aynı anahtarı yeni adresle
kullanabilirsiniz. Paylaşım kartındaki **Bağlantı bilgileri** adresleri gösterir; sakladığınız anahtarı
girerek güncel sohbet linkini kopyalayabilirsiniz. Cloudflare adresi yeniden başlatmada değişebilir;
anahtar tünel adresinden bağımsızdır.
Sohbet adresi `https://<tünel>/chat/<bağlantı-slug>#key=<anahtar>`;
OpenAI Base URL `https://<tünel>/c/<slug>/v1`, Anthropic Base URL `https://<tünel>/c/<slug>` olur.

### Ücretsiz tünel seçenekleri

| Seçenek | Gereken | Adres | Akış |
|---|---|---|---|
| Cloudflare Quick | cloudflared, hesap/domain yok | Geçici `trycloudflare.com` | SSE desteklenmez; sohbet ve API `stream:false` kullanır |
| ngrok Free | ngrok ve ücretsiz hesap authtoken'ı | Hesabın otomatik atanmış dev domain'i | Standart streaming API geçişi |

Ücretli domain, ödeme veya plan yükseltme işlemi uygulama tarafından yapılmaz. Ücretsiz servislerin
kendi kota ve erişilebilirlik sınırları vardır. ngrok HTML isteklerinde bir karşılama ekranı gösterebilir;
API istemcisinde gerekirse `ngrok-skip-browser-warning: 1` başlığı kullanılabilir.
ngrok authtoken her başlatmada girilir, ayarlara kaydedilmez. Trafik inceleme özelliği kapalı başlatılır.

Cloudflare Quick için [resmî sınırlar](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/),
ngrok için [Free Plan Limits](https://ngrok.com/docs/pricing-limits/free-plan-limits).
Tünel açıkken uygulama ve bilgisayar çalışmaya devam etmelidir. Public listener yalnız 127.0.0.1'de
ayrı rastgele portta çalışır; normal LAN/yönetim portu tünele verilmez. Yönetim, eklenti eşleştirme,
genel/bağlantı anahtarları ve public olmayan cihaz anahtarları bu girişte reddedilir.

### Süre ve bütçe

- Süre dakika cinsinden; `0` süresiz. Süre dolunca yeni istekler reddedilir, devam eden istek tamamlanabilir.
- Süreyi otomatik yenilemek, paylaşımı açık tutar; erişimi kapatma/iptal etme seçenekleri her zaman vardır.
- Token ve istek limitinde `0` sınırsızdır. İstek sayısı kabul anında, tokenlar sağlayıcı bildirdiğinde işlenir.
  Devam eden istekler token sınırını aşabilir; bu bir ön token rezervasyonu değildir.
- Bütçe yenileme aralığı saat cinsinden, oluşturma zamanına göre sabit dönemlerdir. `0` elle yenilemedir.
- Kabul edilen istekte tüketim bildirilmezse (kesinti/iptal dahil), token limitli paylaşım bütçe
  yenilenene kadar yeni istek kabul etmez. Limitsiz paylaşım bilinmeyen tüketim sayısını gösterir.
- **Şimdi yenile** süre başlangıcını ve bütçeyi yeniler. **Erişimi kapat** anahtarı geçici durdurur;
  **İptal et** kalıcı kaldırır. Anahtar sonradan gösterilmez; kaybolursa yeni paylaşım oluşturun.
- Sohbet ve API aynı paylaşım bütçesini kullanır. Anahtar yalnız seçilen bağlantıda çalışır.

## Geliştirici doğrulaması

`npm test` birim ve gerçek yerel HTTP senaryolarını; `npm run test:capacity` gerçek Electron/preload/IPC,
SQLite, filtreler, geçmiş hesap türü, public paylaşım formu, yardımcı program hatası ve akışsız mobil
sohbeti doğrular. Testler public servis başlatmaz veya gerçek hesap kotası tüketmez.
