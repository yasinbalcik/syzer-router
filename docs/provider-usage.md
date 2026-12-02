# Grok, Kimi, ZCode ve OpenCode Go kullanım sorguları

**Sağlayıcılar → hesap → Kullanım → Kullanımı sorgula** ile sağlayıcıdan güncel kota alınır. Kayıtlı OAuth hesabı kullanılır; ek API anahtarı veya çerez girmeniz gerekmez. Aynı sorgu mevcut otomatik yenileme mekanizmasında da çalışır. Hesabın döndürdüğü dönemler, kullanılan/kalan yüzdeler ve varsa sıfırlanma zamanı gösterilir.

Kota sorguları model üretim isteği göndermez. OAuth veya proje tokenı gerekiyorsa mevcut token yenileme/edinme akışı kullanılır. Başarısız sorgu son başarılı ölçümü silmez. HTTP 429 yanıtında `Retry-After` ve mevcut en az beş dakikalık bekleme uygulanır. Ham sağlayıcı yanıtları ve hesap kimlikleri kota verisine kopyalanmaz.

| Sağlayıcı | Kullanım adresi | Kimlik doğrulama | Gösterilen bilgiler |
| --- | --- | --- | --- |
| Grok OAuth | `https://cli-chat-proxy.grok.com/v1/billing?format=credits` | OAuth Bearer, `X-XAI-Token-Auth: xai-grok-cli`, `x-userid`, istemci sürümü | Güncel kredi dönemi, yüzde, reset; varsa satın alınmış kredi bakiyesi ve ek kullanım/harcama sınırı |
| Kimi OAuth | `https://api.kimi.ai/coding/v1/usages`; Çin hesabında `api.kimi.com` | Bölgesel OAuth Bearer | Sunucunun bildirdiği haftalık özet ve süreli limitler; `usage/limits` ve `usages` yanıt biçimleri |
| ZCode / Z.AI | `https://api.z.ai/api/monitor/usage/quota/limit` | OAuth hesabından çözümlenen proje erişim tokenı; `authorization` alanına Bearer eklenmeden | 5 saatlik, varsa haftalık, MCP/araç aylık kotası, plan seviyesi |
| OpenCode Go OAuth | `https://opencode.ai/inference/go/v1/usage` | OAuth Bearer ve `x-opencode-org-id` | 5 saatlik, haftalık, aylık yüzde ve reset |

OpenCode Go'nun belgelenmiş adresi 404/405 döndürürse resmi istemcideki `/zen/go/v1/usage` takma adresi denenir. Kimlik, abonelik veya hız sınırı hatalarında başka uç noktaya geçilmez. Çalışma alanı girişte seçilen hesap kapsamından alınır.

Grok yeni `creditUsagePercent/currentPeriod` alanlarını eski `monthlyLimit/used` alanlarına tercih eder. Satın alınmış bakiye ile ek harcama sınırı ayrı gösterilir. İstemci uyumluluk başlığı resmi kaynakta görülen `1.0.45` sürümüne sabitlenmiştir; servis daha yeni sürüm gerektirirse güncellenmelidir.

Kimi'nin yanıtında olmayan aylık üyelik kotası tahmin edilmez. ZCode'da `percentage` kullanılan yüzdeyi ifade eder; `number=5`, beş saatlik dönemi tanımlar ve token limiti olarak gösterilmez. Haftalık alanı olmayan hesapta haftalık kart oluşturulmaz.

## Araştırma kaynakları

2 Aralık 2026 tarihinde resmi belgeler ve resmi istemci kaynakları incelendi:

- [Grok Build kredi sorgusu ve yanıt sözleşmesi](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/extensions/billing.rs)
- [Grok istemci sürümü](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-version/Cargo.toml)
- [Kimi CLI kullanım sorgusu ve alan eşlemesi](https://github.com/MoonshotAI/kimi-cli/blob/main/src/kimi_cli/ui/shell/usage.py)
- [ZCode kota alanlarının anlamı](https://github.com/zai-org/ZCode/blob/main/docs/bigmodel-coding-plan-usage-quota.md)
- [ZCode OAuth hesapları için istek tokenı çözümlemesi](https://github.com/zai-org/ZCode/blob/main/packages/services/src/model-provider/accountProviderRequestAuthService.ts)
- [ZCode kullanım sorgusu yetkilendirmesi](https://github.com/zai-org/ZCode/blob/main/packages/services/src/usage-stats/providers/bigmodelUsageQuotaProvider.ts)
- [OpenCode Go kullanım API'si](https://opencode.ai/docs/console/go/#usage)
- [OpenCode OAuth kullanım sorgusu ve çalışma alanı başlığı](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/usage-limits.ts)

Yerel testler sağlayıcı yanıtlarını taklit eder. ZCode sorgusu 2 Aralık 2026 tarihinde gerçek hesapla ayrıca doğrulandı: servis `CREDIT_LIMIT` türünde 5 saatlik ve haftalık kredi havuzları döndürüyor. Bu tür eski `TOKENS_LIMIT` ve araçlara ait `TIME_LIMIT` ile birlikte desteklenir. Kredi havuzlarının `usage/currentValue` alanları toplam/kullanılan kredi olarak gösterilir; `number` dönem uzunluğu olarak kalır. Diğer sağlayıcıların gerçek hesap kullanım değerleri bu çalışma sırasında sorgulanmadı.
