using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Miftah.Api.Syarah;
using Npgsql;

namespace Miftah.Tests;

/// <summary>مفتاح + محاكي سيارة آب داخل الاختبار، كل واحد بقاعدة PostgreSQL حقيقية جديدة. الاتصال بينهما HTTP فعلي عبر خادم الاختبار</summary>
public sealed class Platform : IAsyncLifetime
{
    public static readonly string PgBase = Environment.GetEnvironmentVariable("TEST_PG") ?? "Host=localhost;Username=miftah;Password=miftah";
    readonly string suffix = Guid.NewGuid().ToString("N")[..8];
    public WebApplicationFactory<Syarah.Sandbox.SandboxDb> Sandbox = null!;
    public WebApplicationFactory<Miftah.Api.Data.MiftahDb> Miftah = null!;
    string MiftahDbName => "miftah_t_" + suffix; string SandboxDbName => "syarah_t_" + suffix;

    public async Task InitializeAsync()
    {
        await using (var c = new NpgsqlConnection(PgBase + ";Database=postgres"))
        {
            await c.OpenAsync();
            foreach (var n in new[] { MiftahDbName, SandboxDbName }) await new NpgsqlCommand($"CREATE DATABASE {n}", c).ExecuteNonQueryAsync();
        }
        Sandbox = new WebApplicationFactory<Syarah.Sandbox.SandboxDb>().WithWebHostBuilder(b => b.UseSetting("ConnectionStrings:Sandbox", $"{PgBase};Database={SandboxDbName}"));
        var handler = Sandbox.Server.CreateHandler();
        Miftah = new WebApplicationFactory<Miftah.Api.Data.MiftahDb>().WithWebHostBuilder(b =>
        {
            b.UseSetting("ConnectionStrings:Miftah", $"{PgBase};Database={MiftahDbName}");
            b.UseSetting("Syarah:BaseUrl", "http://sandbox/");
            b.UseSetting("Storage:Path", Path.Combine(Path.GetTempPath(), "mft-docs-" + suffix));
            b.UseSetting("Health:IntervalSeconds", "3600");
            b.UseSetting("Otp:CooldownSeconds", "0");
            b.ConfigureServices(s => s.AddHttpClient<ISyarahClient, HttpSyarahClient>().ConfigurePrimaryHttpMessageHandler(() => Sandbox.Server.CreateHandler()));
        });
        _ = Miftah.Server;
        _ = handler;
    }
    public async Task DisposeAsync()
    {
        await Miftah.DisposeAsync(); await Sandbox.DisposeAsync();
        NpgsqlConnection.ClearAllPools();
        await using var c = new NpgsqlConnection(PgBase + ";Database=postgres"); await c.OpenAsync();
        foreach (var n in new[] { MiftahDbName, SandboxDbName }) await new NpgsqlCommand($"DROP DATABASE IF EXISTS {n} WITH (FORCE)", c).ExecuteNonQueryAsync();
    }

    public HttpClient Client()
    {
        var c = Miftah.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = true });
        c.DefaultRequestHeaders.Add("X-Miftah", "1");
        return c;
    }
    public HttpClient SandboxClient() => Sandbox.CreateClient();
    public static string Doc(string n) => Path.Combine(AppContext.BaseDirectory, "../../../../../../demo/documents", n);
}

public static class Http
{
    public static readonly JsonSerializerOptions J = new(JsonSerializerDefaults.Web);
    public static async Task<JsonElement> Json(this HttpResponseMessage r, int? expect = 200)
    {
        var t = await r.Content.ReadAsStringAsync();
        if (expect is not null && (int)r.StatusCode != expect) throw new Exception($"{r.RequestMessage?.Method} {r.RequestMessage?.RequestUri} → {(int)r.StatusCode}: {t}");
        return string.IsNullOrEmpty(t) ? default : JsonSerializer.Deserialize<JsonElement>(t);
    }
    public static Task<HttpResponseMessage> Post(this HttpClient c, string url, object? body = null) => c.PostAsJsonAsync(url, body ?? new { });
    public static async Task<JsonElement> Upload(this HttpClient c, string url, string file)
    {
        using var content = new MultipartFormDataContent();
        content.Add(new ByteArrayContent(await File.ReadAllBytesAsync(file)), "file", Path.GetFileName(file));
        return await (await c.PostAsync(url, content)).Json();
    }
    public static string S(this JsonElement e, string p) => e.GetProperty(p).ToString();
    public static async Task<string> SmsCode(this HttpClient c, string phone)
    {
        for (var i = 0; i < 40; i++)
        {
            var inbox = await (await c.GetAsync("/api/test/inbox?to=" + Uri.EscapeDataString(phone))).Json();
            var m = inbox.EnumerateArray().FirstOrDefault();
            if (m.ValueKind != JsonValueKind.Undefined) return System.Text.RegularExpressions.Regex.Match(m.S("body"), @"\d{6}").Value;
            await Task.Delay(50);
        }
        throw new Exception("no sms");
    }
}
