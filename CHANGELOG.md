# Sürüm geçmişi

## [0.2.0] - 2026-12-02

- Syzer Router MIT lisansıyla açık kaynak olarak yayımlandı; Windows x64 kurulum paketi herkese açık GitHub Releases üzerinden indirilebilir.
- Birleşik çalışma alanı tasarımı: uygulama/proje seçimi, bağlantıya özel hesap önceliği, kullanım özetleri, 15 px köşeler ve hareket tercihlerine saygılı buton etkileşimleri.
- ZCode / Z.AI ve OpenCode Go için tarayıcıyla OAuth hesap bağlantısı eklendi. OpenCode'un göreli cihaz onay adresleri desteklenir.
- Grok, Kimi, ZCode ve OpenCode Go kullanım/kota sorguları eklendi. ZCode'un CREDIT_LIMIT kredi havuzları ve Kimi'nin farklı kullanım yanıtları desteklenir.
- Kalıcı yerel SQLite ölçüm arşivi, hesap kapasitesi karşılaştırmaları ve sağlayıcının bildirdiği hesap türü takibi eklendi.
- Süre, model ve bütçe sınırlı public sohbet/API paylaşımı; Cloudflare Quick ve ngrok tünelleri eklendi. Genel yönetim anahtarı public girişten kullanılamaz.
- Veri kurtarma, şifreli yedekleme, toplu anahtar yönetimi ve Gateway çıktılarına yönelik iyileştirmeler eklendi.

- Gemini Web üyeliğini Chrome/Edge eklentisi üzerinden bağlayan deneysel sağlayıcı eklendi. Ayrı tarayıcı sekmesi, eşleştirme, iptal ve metin üzerinden araç çağrısı desteği içerir.
- Gemini Web araç yanıtları korumalı JSON kod bloğunda işlenir; bozuk çağrılar başarılı sohbet yanıtı sayılmaz.
- OpenRouter anahtarları eklenirken ve değiştirilirken kimlik sorgusuna ek olarak gerçek ücretsiz model isteğiyle doğrulanır. Model kullanımı engellenmiş hesaplar reddedilir; geçici hatalar ayrı gösterilir.
- Türkçe hesap adlarının HTTP yanıt başlıklarında hata oluşturması düzeltildi.

## [0.1.2] - 2026-11-06

- README ve kurulum belgeleri uygulamayı ilk kez indirecek kullanıcılar için düzenlendi.
- Aynı uygulama kurulumu private testten public dağıtıma geçişte anahtarsız güncellemeleri alabilir.
- Her sürümde değişiklik notları, Windows kurulumu ve güncelleme dosyalarını içeren Release otomatik yayımlanır.
- Yerel geliştirme notları ve ekran görüntüleri dağıtılacak kaynak ağacından ayrıldı.

## [0.1.1] - 2026-11-06

- Windows x64 kurulum paketi, masaüstü ve Başlat menüsü kısayolları eklendi.
- Açılışta GitHub güncelleme kontrolü ve kullanıcı onayıyla indirme/kurulum eklendi.
- Özel depo erişim anahtarının Windows hesabına bağlı şifreli saklanması eklendi.
- GitHub Windows testlerinde kısa klasör yolları ve zaman aşımı taklitleri düzeltildi.

## [0.1.0] - 2026-11-06

- Çoklu sağlayıcı/hesap yönetimi, yerel geçit, bağlantılar ve yedek model zincirleri.
- Kota takibi, kullanım analizi, güvenli teşhis ve şifreli yedekleme.
- İlk geliştirme etiketi; dağıtılmış kurulum sürümü değildir.
