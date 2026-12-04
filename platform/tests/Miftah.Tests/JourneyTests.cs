using System.Diagnostics;
using System.Text.Json;
using Xunit.Abstractions;

namespace Miftah.Tests;

/// <summary>الرحلة الكاملة: مستندات ← الناقص فقط ← مراجعة ← تحقق ← حساب في سيارة آب ← أول مركبة بحدها ← جاهزية ← تعبئة تجريبية</summary>
[Collection("platform")]
public class JourneyTests(ITestOutputHelper o)
{
    readonly Platform p = PlatformFixture.P;

    async Task<(HttpClient c, JsonElement v, string id)> UploadAll(params string[] docs)
    {
        var c = p.Client();
        var v = await (await c.Post("/api/reg")).Json();
        var id = v.S("id");
        foreach (var d in docs) v = await c.Upload($"/api/reg/{id}/documents", Platform.Doc(d));
        return (c, v, id);
    }

    [Fact]
    public async Task Full_journey_creates_account_and_vehicle_then_refuels()
    {
        var sw = Stopwatch.StartNew();
        var (c, v, id) = await UploadAll("01-cr-alofoq.pdf", "02-vat-alofoq.pdf", "03-address-alofoq.png");
        Assert.Equal(3, v.GetProperty("documents").GetArrayLength()); // كل مستند يظهر مرة واحدة
        // يسأل عن الناقص فقط: الجوال والبريد (الاسم والسجل والضريبة والعنوان من المستندات، والمفوّض من مدير السجل)
        var missing = v.GetProperty("missing").EnumerateArray().Select(m => m.S("key")).OrderBy(x => x).ToList();
        o.WriteLine("missing: " + string.Join(",", missing));
        Assert.Equal(["email", "phone"], missing);
        var fields = v.GetProperty("fields").EnumerateArray().ToDictionary(f => f.S("key"));
        Assert.Equal("1010987654", fields["crNumber"].S("value"));
        Assert.Equal("01-cr-alofoq.pdf", fields["crNumber"].S("docName"));
        Assert.Equal("RAKA2929", fields["addrShortCode"].S("value"));
        Assert.Equal("سالم عبدالله القحطاني", fields["repName"].S("value"));

        v = await (await c.PatchAsync($"/api/reg/{id}/fields", System.Net.Http.Json.JsonContent.Create(new { values = new { phone = "0551234567", email = "ops@alofoq.example" } }))).Json();
        Assert.Equal("review", v.S("next"));
        v = await (await c.Post($"/api/reg/{id}/review", new { hash = v.S("reviewHash") })).Json();
        Assert.Equal("verify_phone", v.S("next"));
        var ch = await (await c.Post($"/api/reg/{id}/otp")).Json();
        var code = await c.SmsCode("+966551234567");
        // رمز خاطئ يُرفض ويُحسب
        Assert.Equal(422, (int)(await c.Post($"/api/reg/{id}/otp/verify", new { challengeId = ch.S("challengeId"), code = "000000" })).StatusCode);
        v = await (await c.Post($"/api/reg/{id}/otp/verify", new { challengeId = ch.S("challengeId"), code })).Json();
        Assert.Equal("create_account", v.S("next"));

        v = await (await c.Post($"/api/reg/{id}/account")).Json();
        var acc = v.GetProperty("account");
        Assert.StartsWith("SA-", acc.S("accountId"));
        Assert.Equal("created", acc.S("mode"));
        Assert.Equal("first_vehicle", v.S("next"));

        v = await (await c.Post($"/api/reg/{id}/vehicle", new { plate = "أ ب ح ١٢٣٤", fuelType = "diesel", period = "daily", liters = 60 })).Json();
        var secs = v.GetProperty("timing").GetProperty("seconds").GetDouble();
        o.WriteLine($"first upload → first vehicle saved: {secs}s (wall {sw.Elapsed.TotalSeconds:0.0}s)");
        Assert.True(secs < 60);
        Assert.Equal("daily", v.GetProperty("vehicle").S("period"));
        // حساب جديد برصيد صفر: الشرط الناقص محدد بالضبط
        Assert.Equal("readiness", v.S("next"));
        var bad = v.GetProperty("readiness").GetProperty("conditions").EnumerateArray().Where(x => !x.GetProperty("ok").GetBoolean()).Select(x => x.S("code")).ToList();
        Assert.Equal(["BALANCE"], bad);

        // لا تكرار: إعادة فتح الحساب وإعادة حفظ المركبة تعيد نفس المعرفات
        var again = await (await c.Post($"/api/reg/{id}/vehicle", new { plate = "أ ب ح ١٢٣٤", fuelType = "diesel", period = "daily", liters = 60 })).Json();
        Assert.Equal(v.GetProperty("vehicle").S("id"), again.GetProperty("vehicle").S("id"));
        var sbx = p.SandboxClient(); sbx.DefaultRequestHeaders.Add("X-Api-Key", "sandbox-test-key");
        var vehicles = await (await sbx.GetAsync($"/v1/accounts/{acc.S("accountId")}/vehicles")).Json();
        Assert.Equal(1, vehicles.GetArrayLength());

        // العميل مسجّل الدخول الآن: شحن تجريبي ثم إعادة الفحص ← جاهز للتعبئة
        await (await c.Post("/api/portal/wallet/test-topup")).Json();
        v = await (await c.Post($"/api/reg/{id}/readiness")).Json();
        Assert.Equal("done", v.S("next"));
        Assert.True(v.GetProperty("ready").GetBoolean());

        var tx = await (await c.Post($"/api/portal/vehicles/{v.GetProperty("vehicle").S("id")}/test-refuel", new { liters = 40 })).Json();
        Assert.Equal("approved", tx.S("status"));
        // تجاوز الحد اليومي (60 لتر) يُرفض بالسبب
        var over = await (await c.Post($"/api/portal/vehicles/{v.GetProperty("vehicle").S("id")}/test-refuel", new { liters = 30 })).Json();
        Assert.Equal("declined", over.S("status"));
        Assert.Equal("LIMIT_EXCEEDED", over.S("declineCode"));
    }

    [Fact]
    public async Task Existing_account_uses_verify_and_link_not_duplicate()
    {
        var (c, v, id) = await UploadAll("09-cr-existing-ruwad.pdf");
        var values = new Dictionary<string, string> { ["vatNumber"] = "300000000100003", ["addrShortCode"] = "RRRA1234", ["addrCity"] = "الرياض", ["phone"] = "0551112222", ["email"] = "a@ruwad.example", ["repName"] = "خالد العتيبي" };
        foreach (var k in v.GetProperty("fields").EnumerateArray().Where(f => f.S("value") != "" && f.GetProperty("value").ValueKind == JsonValueKind.String).Select(f => f.S("key"))) values.Remove(k);
        v = await (await c.PatchAsync($"/api/reg/{id}/fields", System.Net.Http.Json.JsonContent.Create(new { values }))).Json();
        Assert.Empty(v.GetProperty("missing").EnumerateArray());
        v = await (await c.Post($"/api/reg/{id}/review", new { hash = v.S("reviewHash") })).Json();
        var ch = await (await c.Post($"/api/reg/{id}/otp")).Json();
        await (await c.Post($"/api/reg/{id}/otp/verify", new { challengeId = ch.S("challengeId"), code = await c.SmsCode("+966551112222") })).Json();
        v = await (await c.Post($"/api/reg/{id}/account")).Json();
        Assert.Equal("link_account", v.S("next"));
        Assert.Equal("SA-100002", v.GetProperty("existing").S("accountId"));
        var sent = await (await c.Post($"/api/reg/{id}/link")).Json();
        Assert.Contains("•", sent.S("sentTo"));
        // الرمز يصل لجوال الحساب المسجل في سيارة آب (صندوق المحاكي)
        var sbx = p.SandboxClient();
        var outbox = await (await sbx.GetAsync("/sandbox/outbox")).Json();
        var code = System.Text.RegularExpressions.Regex.Match(outbox.EnumerateArray().First(m => m.S("to") == "+966500000301").S("body"), @"\d{6}").Value;
        v = await (await c.Post($"/api/reg/{id}/link/confirm", new { code })).Json();
        Assert.Equal("linked", v.GetProperty("account").S("mode"));
        Assert.Equal("SA-100002", v.GetProperty("account").S("accountId"));
        sbx.DefaultRequestHeaders.Add("X-Api-Key", "sandbox-test-key");
        var lk = await (await sbx.GetAsync("/v1/accounts/lookup?cr=1010000001")).Json();
        Assert.Equal("SA-100002", lk.S("accountId"));
    }

    [Fact]
    public async Task Resume_after_syarah_outage_does_not_duplicate_account()
    {
        var (c, v, id) = await UploadAll("01-cr-alofoq.pdf", "02-vat-alofoq.pdf", "03-address-alofoq.png");
        // سجل مختلف عن الاختبار الأول
        v = await (await c.PatchAsync($"/api/reg/{id}/fields", System.Net.Http.Json.JsonContent.Create(new { values = new { crNumber = "1010777777", phone = "0553334444", email = "x@y.example" } }))).Json();
        v = await (await c.Post($"/api/reg/{id}/review", new { hash = v.S("reviewHash") })).Json();
        var ch = await (await c.Post($"/api/reg/{id}/otp")).Json();
        await (await c.Post($"/api/reg/{id}/otp/verify", new { challengeId = ch.S("challengeId"), code = await c.SmsCode("+966553334444") })).Json();
        var sbx = p.SandboxClient();
        // ١) نُفّذ الإنشاء وضاع الرد مرتين، ثم انقطاع كامل: العميل يرى رسالة ويبقى الطلب في خطوته
        await sbx.Post("/sandbox/faults", new { route = "POST /v1/accounts", mode = "after_commit", times = 1 });
        await sbx.Post("/sandbox/faults", new { route = "POST /v1/accounts", mode = "down", times = 10 });
        var r = await c.Post($"/api/reg/{id}/account");
        Assert.Equal(503, (int)r.StatusCode);
        await sbx.DeleteAsync("/sandbox/faults");
        // ٢) «كمّل»: نفس مفتاح منع التكرار ← نفس الحساب الذي أُنشئ فعلًا
        v = await (await c.Post($"/api/reg/{id}/continue")).Json();
        Assert.Equal("first_vehicle", v.S("next"));
        sbx.DefaultRequestHeaders.Add("X-Api-Key", "sandbox-test-key");
        var lk = await (await sbx.GetAsync("/v1/accounts/lookup?cr=1010777777")).Json();
        Assert.Equal(lk.S("accountId"), v.GetProperty("account").S("accountId"));
    }
}

[CollectionDefinition("platform")]
public class PlatformCollection : ICollectionFixture<PlatformFixture>;

public class PlatformFixture : IAsyncLifetime
{
    public static Platform P { get; private set; } = null!;
    public async Task InitializeAsync() { P = new Platform(); await P.InitializeAsync(); }
    public Task DisposeAsync() => P.DisposeAsync();
}
