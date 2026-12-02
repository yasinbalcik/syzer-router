# ZCode ve OpenCode Go hesap girişi

**Sağlayıcılar → Sağlayıcı ekle** ekranından **ZCode / Z.AI** veya **OpenCode Go** seçin. Sağlayıcıyı ekleyip **OAuth ile giriş** düğmesiyle tarayıcıda hesabınızı bağlayın. Tarayıcıdaki onay tamamlanınca giriş penceresi kapanır; ardından modelleri sorgulayabilirsiniz.

## ZCode

Z.AI Coding Plan hesabını kullanır. Resmi ZCode CLI akışındaki tarayıcı onayı arka planda sorgulanır; callback portu veya elle kod yapıştırma gerekmez. Bu sağlayıcı BigModel Çin hesabı girişini kapsamaz.

Model erişimi için Z.AI hesabının varsayılan kişisel projesindeki `zcode-api-key` kullanılır; bulunmazsa resmi istemcinin yaptığı gibi oluşturulur. OAuth kimlik bilgisi yerel şifreli hesap deposunda saklanır. İşletme tokenı ve kısa ömürlü proje erişim tokenı diske yazılmaz. Model isteklerine yalnız proje erişim tokenı gönderilir. Proje tokenı süresi dolmadan yeniden alınır; Z.AI hesap oturumu reddedilirse yeniden giriş gerekir. Kota sorgusu için [kullanım sorguları](provider-usage.md) belgesine bakın.

## OpenCode Go

Tarayıcıda cihaz kodunu onaylayın. Girişte seçilen çalışma alanı korunur; çalışma alanı döndürmeyen eski sunucu yanıtlarında çalışma alanları ada ve kimliğe göre sıralanarak ilki seçilir. Uygun Go planı ve model erişimi gerekir.

Erişim ve yenileme tokenları yerel şifreli hesap deposunda saklanır. Süresi yaklaşan erişim tokenı yenilenir; aynı anda gelen istekler tek yenilemeyi paylaşır. Çalışma alanı kimliği ve Syzer Router kullanıcı aracısı model isteklerine eklenir. Sohbetin ilk kullanıcı mesajı ve hesap kimliğinin özeti oturum başlığı olarak gönderilir; aynı ilk mesajla açılan ayrı sohbetler aynı başlığı paylaşabilir. Kota sorgusu için [kullanım sorguları](provider-usage.md) belgesine bakın.

## Kaynaklar ve doğrulama

- [ZCode CLI giriş sözleşmesi](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/design/v2/auth-login.md)
- [ZCode proje tokenı istemcisi](https://github.com/zai-org/ZCode/blob/main/packages/shared/src/project-access-token-client.ts)
- [OpenCode hesap OAuth uygulaması](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/plugin/provider/opencode.ts)
- [OpenCode Go belgeleri](https://opencode.ai/docs/console/go/)

Yerel testler ağ yanıtlarını taklit eder; gerçek abonelikle tarayıcı girişi ve model üretimi ayrıca doğrulanmalıdır.
