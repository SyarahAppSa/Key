using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Miftah.Api.Syarah;

// عقد الربط مع نظام سيارة آب (الحسابات والمركبات والسائقين وحدود الوقود والأهلية والتعبئة).
// كل طلب إنشاء يحمل Idempotency-Key ثابتًا لكل خطوة في طلب التسجيل حتى لا يتكرر الحساب أو المركبة عند الاستئناف.

public record AccountLookup(bool Exists, string? AccountId, string? Status, string? MaskedPhone, string? Name);
public record CreatedAccount(string AccountId, string UserId, string Status, bool RequireDriver, bool RequireNfc);
public record AccountInfo(string AccountId, string CrNumber, string Name, string Status, string PaymentMode, decimal BalanceSar, decimal CreditLimitSar, FleetPolicyInfo FleetPolicy);
public record FleetPolicyInfo(bool RequireDriver, bool RequireNfc);
public record LinkStarted(string RequestId, string SentTo, DateTimeOffset ExpiresAt);
public record LinkConfirmed(string AccountId, string UserId);
public record PolicyInfo(string Period, decimal Liters);
public record VehicleInfo(string Id, string AccountId, string Plate, string? Label, string FuelType, string Status, PolicyInfo? Policy, string? NfcTag, string? DriverId);
public record DriverInfo(string Id, string Name, string Status, bool Existing = false);
public record DriverRow(string Id, string Name, string Phone, string Status);
public record ConditionInfo(string Code, bool Ok, string Message);
public record EligibilityInfo(bool Eligible, List<ConditionInfo> Conditions, decimal? RemainingLiters);
public record RefuelResult(string TransactionId, string Status, string? DeclineCode, string Message, decimal Liters, decimal AmountSar, decimal BalanceSar);
public record TxInfo(string Id, string VehicleId, string? DriverId, string StationId, string FuelType, decimal Liters, decimal AmountSar, string Status, string? DeclineCode, DateTimeOffset At);
public record WalletInfo(decimal BalanceSar, decimal CreditLimitSar, string PaymentMode);
public record NewAccount(string CrNumber, string Name, string? VatNumber, string Phone, string? Email, string? City, string? AddressShortCode, string? RepName);

/// <summary>خطأ قاعدة عمل من سيارة آب (رمز ورسالة) — لا يُعاد تلقائيًا</summary>
public class SyarahRuleException(int status, string code, string message, JsonElement? body = null) : Exception(message)
{
    public int Status { get; } = status; public string Code { get; } = code; public JsonElement? Body { get; } = body;
}
/// <summary>تعذر الوصول أو عطل مؤقت: الخطوة تبقى قابلة لإعادة المحاولة بنفس مفتاح منع التكرار</summary>
public class SyarahUnavailableException(string message) : Exception(message);

public interface ISyarahClient
{
    Task<AccountLookup> LookupAccountAsync(string cr, CancellationToken ct);
    Task<CreatedAccount> CreateAccountAsync(NewAccount a, string idemKey, CancellationToken ct);
    Task<AccountInfo> GetAccountAsync(string accountId, CancellationToken ct);
    Task<LinkStarted> StartLinkAsync(string accountId, CancellationToken ct);
    Task<LinkConfirmed> ConfirmLinkAsync(string requestId, string code, CancellationToken ct);
    Task<List<VehicleInfo>> ListVehiclesAsync(string accountId, CancellationToken ct);
    Task<VehicleInfo> CreateVehicleAsync(string accountId, string plate, string fuelType, string? label, string idemKey, CancellationToken ct);
    Task<VehicleInfo> SetPolicyAsync(string vehicleId, string period, decimal liters, CancellationToken ct);
    Task IssueNfcAsync(string vehicleId, CancellationToken ct);
    Task<List<DriverRow>> ListDriversAsync(string accountId, CancellationToken ct);
    Task<DriverInfo> CreateDriverAsync(string accountId, string name, string phone, string idemKey, CancellationToken ct);
    Task<VehicleInfo> AssignDriverAsync(string vehicleId, string driverId, CancellationToken ct);
    Task<EligibilityInfo> EligibilityAsync(string vehicleId, CancellationToken ct);
    Task<List<TxInfo>> TransactionsAsync(string accountId, DateTimeOffset from, DateTimeOffset to, CancellationToken ct);
    Task<WalletInfo> WalletAsync(string accountId, CancellationToken ct);
    /// <summary>بيئة الاختبار فقط: محاكاة جهاز المحطة يقرأ شريحة المركبة ويطلب التعبئة</summary>
    Task<RefuelResult> TestRefuelAsync(string vehicleId, decimal liters, string idemKey, CancellationToken ct);
    Task<bool> PingAsync(CancellationToken ct);
    /// <summary>بيئة الاختبار فقط: شحن المحفظة لتجربة شرط الرصيد</summary>
    Task<decimal> TestTopUpAsync(string accountId, decimal amount, CancellationToken ct);
}

public class HttpSyarahClient(HttpClient http, ILogger<HttpSyarahClient> log) : ISyarahClient
{
    static readonly JsonSerializerOptions J = new(JsonSerializerDefaults.Web) { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };

    async Task<T> SendAsync<T>(HttpMethod method, string url, object? body, string? idemKey, CancellationToken ct, int attempts = 3)
    {
        for (var i = 1; ; i++)
        {
            using var req = new HttpRequestMessage(method, url);
            if (body is not null) req.Content = JsonContent.Create(body, options: J);
            if (idemKey is not null) req.Headers.Add("Idempotency-Key", idemKey);
            HttpResponseMessage res;
            try { res = await http.SendAsync(req, ct); }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
            {
                log.LogWarning("syarah {Method} {Url} attempt {I} failed: {Err}", method, url, i, e.GetType().Name);
                // بلا مفتاح منع تكرار لا نعيد طلبات الإنشاء تلقائيًا
                if (i >= attempts || (method != HttpMethod.Get && idemKey is null)) throw new SyarahUnavailableException("تعذر الوصول إلى سيارة آب");
                await Task.Delay(200 * i, ct); continue;
            }
            using (res)
            {
                if ((int)res.StatusCode >= 500 || res.StatusCode == HttpStatusCode.TooManyRequests)
                {
                    log.LogWarning("syarah {Method} {Url} -> {Status}", method, url, (int)res.StatusCode);
                    if (i >= attempts || (method != HttpMethod.Get && idemKey is null)) throw new SyarahUnavailableException("خدمة سيارة آب غير متاحة مؤقتًا");
                    await Task.Delay(200 * i, ct); continue;
                }
                var text = await res.Content.ReadAsStringAsync(ct);
                if (!res.IsSuccessStatusCode)
                {
                    var el = string.IsNullOrEmpty(text) ? (JsonElement?)null : JsonSerializer.Deserialize<JsonElement>(text);
                    var code = el?.TryGetProperty("code", out var c) == true ? c.GetString()! : res.StatusCode.ToString();
                    var msg = el?.TryGetProperty("message", out var m) == true ? m.GetString()! : "رفضت سيارة آب الطلب";
                    if (res.StatusCode == HttpStatusCode.Unauthorized) log.LogError("syarah credentials rejected");
                    throw new SyarahRuleException((int)res.StatusCode, code, msg, el);
                }
                return JsonSerializer.Deserialize<T>(text, J)!;
            }
        }
    }

    public Task<AccountLookup> LookupAccountAsync(string cr, CancellationToken ct) => SendAsync<AccountLookup>(HttpMethod.Get, $"v1/accounts/lookup?cr={Uri.EscapeDataString(cr)}", null, null, ct);
    public Task<CreatedAccount> CreateAccountAsync(NewAccount a, string k, CancellationToken ct) => SendAsync<CreatedAccount>(HttpMethod.Post, "v1/accounts", a, k, ct);
    public Task<AccountInfo> GetAccountAsync(string id, CancellationToken ct) => SendAsync<AccountInfo>(HttpMethod.Get, $"v1/accounts/{id}", null, null, ct);
    public Task<LinkStarted> StartLinkAsync(string id, CancellationToken ct) => SendAsync<LinkStarted>(HttpMethod.Post, $"v1/accounts/{id}/link-requests", new { }, null, ct, 1);
    public Task<LinkConfirmed> ConfirmLinkAsync(string rid, string code, CancellationToken ct) => SendAsync<LinkConfirmed>(HttpMethod.Post, $"v1/link-requests/{rid}/confirm", new { code }, null, ct, 1);
    public Task<List<VehicleInfo>> ListVehiclesAsync(string id, CancellationToken ct) => SendAsync<List<VehicleInfo>>(HttpMethod.Get, $"v1/accounts/{id}/vehicles", null, null, ct);
    public Task<VehicleInfo> CreateVehicleAsync(string id, string plate, string fuel, string? label, string k, CancellationToken ct) => SendAsync<VehicleInfo>(HttpMethod.Post, $"v1/accounts/{id}/vehicles", new { plate, fuelType = fuel, label }, k, ct);
    public Task<VehicleInfo> SetPolicyAsync(string vid, string period, decimal liters, CancellationToken ct) => SendAsync<VehicleInfo>(HttpMethod.Put, $"v1/vehicles/{vid}/fuel-policy", new { period, liters }, $"policy:{vid}:{period}:{liters}", ct);
    public Task IssueNfcAsync(string vid, CancellationToken ct) => SendAsync<JsonElement>(HttpMethod.Post, $"v1/vehicles/{vid}/nfc-tag", new { }, $"nfc:{vid}", ct);
    public Task<List<DriverRow>> ListDriversAsync(string id, CancellationToken ct) => SendAsync<List<DriverRow>>(HttpMethod.Get, $"v1/accounts/{id}/drivers", null, null, ct);
    public Task<DriverInfo> CreateDriverAsync(string id, string name, string phone, string k, CancellationToken ct) => SendAsync<DriverInfo>(HttpMethod.Post, $"v1/accounts/{id}/drivers", new { name, phone }, k, ct);
    public Task<VehicleInfo> AssignDriverAsync(string vid, string did, CancellationToken ct) => SendAsync<VehicleInfo>(HttpMethod.Put, $"v1/vehicles/{vid}/driver", new { driverId = did }, $"assign:{vid}:{did}", ct);
    public Task<EligibilityInfo> EligibilityAsync(string vid, CancellationToken ct) => SendAsync<EligibilityInfo>(HttpMethod.Get, $"v1/vehicles/{vid}/eligibility", null, null, ct);
    public Task<List<TxInfo>> TransactionsAsync(string id, DateTimeOffset from, DateTimeOffset to, CancellationToken ct) =>
        SendAsync<List<TxInfo>>(HttpMethod.Get, $"v1/accounts/{id}/transactions?from={Uri.EscapeDataString(from.ToString("o"))}&to={Uri.EscapeDataString(to.ToString("o"))}", null, null, ct);
    public Task<WalletInfo> WalletAsync(string id, CancellationToken ct) => SendAsync<WalletInfo>(HttpMethod.Get, $"v1/accounts/{id}/wallet", null, null, ct);
    public async Task<RefuelResult> TestRefuelAsync(string vid, decimal liters, string k, CancellationToken ct)
    {
        try { return await SendAsync<RefuelResult>(HttpMethod.Post, "sandbox/station/refuel", new { vehicleId = vid, liters }, k, ct); }
        catch (SyarahRuleException e) when (e.Body is { } b && b.TryGetProperty("transactionId", out _)) { return b.Deserialize<RefuelResult>(J)!; }
    }
    public async Task<decimal> TestTopUpAsync(string id, decimal amount, CancellationToken ct) => (await SendAsync<JsonElement>(HttpMethod.Post, $"sandbox/accounts/{id}/topup", new { amountSar = amount }, null, ct, 1)).GetProperty("balanceSar").GetDecimal();
    public async Task<bool> PingAsync(CancellationToken ct)
    {
        try { using var r = await http.GetAsync("health", ct); return r.IsSuccessStatusCode; } catch { return false; }
    }
}
