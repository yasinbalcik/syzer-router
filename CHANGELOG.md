# Sürüm geçmişi

## Yayımlanmamış değişiklikler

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
