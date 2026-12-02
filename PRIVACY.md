# Yerel veriler ve gizlilik

Syzer Router kurulumu geliştiricinin hesaplarını veya kayıtlarını içermez. İlk çalıştırmada
kendi sağlayıcılarınızı, hesaplarınızı ve bağlantılarınızı ekleyin.

Windows'ta varsayılan veri klasörü `%APPDATA%/syzer-router/data` konumundadır.
API anahtarları ve OAuth kimlik bilgileri yerel depoda şifrelenir. Ayarlar, bağlantılar,
kota/kullanım sayaçları ve teşhis kayıtları da bu profilde saklanır.
Kurulum klasörü ayrı olduğu için uygulama güncellemesinde bu profil korunur; veriler dağıtıma eklenmez.

Model isteğiniz ve gerekli yetkilendirme bilgisi seçtiğiniz sağlayıcıya gönderilir.
Güncelleme kontrolü GitHub'daki uygulama sürümlerine bağlanır; sağlayıcı hesapları ve
kullanım geçmişi güncelleme isteğine eklenmez.

**Ölçüm arşivi:** `data/measurements.sqlite` ayrı bir yerel SQLite dosyasıdır. İstek zamanı,
hesap/sağlayıcı/bağlantı adları ve kimlikleri, o andaki hesap türü, model, sonuç, bildirilen tokenlar,
süre, güvenli yönlendirme nedenleri ve kota dönemleri saklanır. Mesajlar, model yanıtları,
API anahtarları, OAuth tokenları ve ham sağlayıcı hata metinleri arşive yazılmaz.
Bu dosya uygulama tarafından ayrıca şifrelenmez; işletim sistemi profil izinleriyle korunur.
Detaylar otomatik silinmez. **Hesap kapasitesi → Ölçüm geçmişini sil** arşivdeki istek/kota kayıtlarını,
mevcut kullanım analizi özetlerini ve son istek listesini temizler; hesap bilgileri korunur.
Şifreli ayar yedekleri ve eski otomatik kopyalar bu silme işleminden etkilenmez.
SQLite arşivi taşınabilir ayar yedeğine dahil değildir.

**Public paylaşım:** Tüneli başlattığınızda izin verdiğiniz sohbet/model API trafiği Cloudflare veya
ngrok üzerinden geçer. Sağlayıcı ve tünel servislerinin veri işleme koşulları geçerlidir.
Yönetim ekranı ve genel geçit anahtarı public girişten kullanılamaz; ayrı paylaşım anahtarı gerekir.
Paylaşım anahtarları yerel ayarlarda hash olarak saklanır ve yalnız oluşturulurken gösterilir.
ngrok authtoken değeri ölçümlere veya ayar yedeğine yazılmaz. Yardımcı programın geçici
yapılandırma dosyasında bulunur ve tünel durdurulunca silinir; beklenmedik süreç kapanmalarında
işletim sisteminin geçici klasöründe kalmış bir dosya bulunabilir.
Özel test döneminde girilen GitHub anahtarı veri klasörünün yanında ayrı bir şifreli dosyada saklanır;
uygulamanın taşınabilir yedeğine eklenmez ve arayüze geri verilmez.

Şifreli yedekleri ve yerel profilinizi koruyun. Sorun bildirirken gerçek API anahtarı,
OAuth tokenı, cihaz anahtarı, yönetim anahtarı veya erişim içeren paylaşım bağlantısı göndermeyin.
Ekran görüntülerinde hesap adlarını ve kişisel ağ bilgilerini gizleyin.
