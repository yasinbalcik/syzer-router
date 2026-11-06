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
Özel test döneminde girilen GitHub anahtarı veri klasörünün yanında ayrı bir şifreli dosyada saklanır;
uygulamanın taşınabilir yedeğine eklenmez ve arayüze geri verilmez.

Şifreli yedekleri ve yerel profilinizi koruyun. Sorun bildirirken gerçek API anahtarı,
OAuth tokenı, cihaz anahtarı, yönetim anahtarı veya erişim içeren paylaşım bağlantısı göndermeyin.
Ekran görüntülerinde hesap adlarını ve kişisel ağ bilgilerini gizleyin.
