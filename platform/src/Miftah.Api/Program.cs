using System.Security.Claims;
using System.Text.Json;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.EntityFrameworkCore;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.EntityFrameworkCore;
using Miftah.Api.Admin;
using Miftah.Api.Assist;
using Miftah.Api.Data;
using Miftah.Api.Endpoints;
using Miftah.Api.Fleet;
using Miftah.Api.Infra;
using Miftah.Api.Journey;
using Miftah.Api.Reading;
using Miftah.Api.Reports;
using Miftah.Api.Syarah;

var builder = WebApplication.CreateBuilder(args);
var cfg = builder.Configuration;
// خارج بيئة الاختبار: لا تشغيل بأسرار افتراضية
if (!cfg.GetValue("Miftah:TestEnvironment", true) && (string.IsNullOrEmpty(cfg["Miftah:Secret"]) || string.IsNullOrEmpty(cfg["Storage:Key"]) || string.IsNullOrEmpty(cfg["Syarah:ApiKey"])))
    throw new InvalidOperationException("Production requires Miftah:Secret, Storage:Key and Syarah:ApiKey from the secrets manager");

builder.Services.AddDbContext<MiftahDb>(o => o.UseNpgsql(cfg.GetConnectionString("Miftah") ?? "Host=localhost;Database=miftah;Username=miftah;Password=miftah"));
builder.Services.AddDataProtection().PersistKeysToDbContext<KeysDb>().SetApplicationName("miftah");
builder.Services.AddDbContext<KeysDb>(o => o.UseNpgsql(cfg.GetConnectionString("Miftah") ?? "Host=localhost;Database=miftah;Username=miftah;Password=miftah"));
builder.Services.AddHttpClient<ISyarahClient, HttpSyarahClient>(h =>
{
    h.BaseAddress = new Uri((cfg["Syarah:BaseUrl"] ?? "http://localhost:5081").TrimEnd('/') + "/");
    h.DefaultRequestHeaders.Add("X-Api-Key", cfg["Syarah:ApiKey"] ?? "sandbox-test-key");
    h.Timeout = TimeSpan.FromSeconds(cfg.GetValue("Syarah:TimeoutSeconds", 15));
});
builder.Services.AddHttpClient("ai", h => h.Timeout = TimeSpan.FromSeconds(30));
builder.Services.AddSingleton<Ocr>();
builder.Services.AddSingleton<DocumentReader>();
builder.Services.AddSingleton<IDocumentStore, EncryptedFileStore>();
builder.Services.AddSingleton<IMessageSender, TestInboxSender>();
builder.Services.AddScoped<Outbox>();
builder.Services.AddScoped<OtpService>();
builder.Services.AddScoped<Controls>();
builder.Services.AddScoped<AuditLog>();
builder.Services.AddScoped<RegistrationService>();
builder.Services.AddScoped<FleetService>();
builder.Services.AddScoped<InquiryService>();
builder.Services.AddScoped<ReportService>();
builder.Services.AddScoped<AdminService>();
builder.Services.AddSingleton<AiRouter>();
builder.Services.AddSingleton<HealthMonitor>();
builder.Services.AddHostedService<OutboxWorker>();
builder.Services.AddHostedService<ReportScheduler>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<HealthMonitor>());

builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(CookieAuthenticationDefaults.AuthenticationScheme, o =>
    {
        o.Cookie.Name = "mft"; o.Cookie.HttpOnly = true; o.Cookie.SameSite = SameSiteMode.Lax;
        o.Cookie.SecurePolicy = cfg.GetValue("Miftah:SecureCookies", false) ? CookieSecurePolicy.Always : CookieSecurePolicy.SameAsRequest;
        o.ExpireTimeSpan = TimeSpan.FromDays(14); o.SlidingExpiration = true;
        o.Events.OnRedirectToLogin = c => { c.Response.StatusCode = 401; return Task.CompletedTask; };
        o.Events.OnRedirectToAccessDenied = c => { c.Response.StatusCode = 403; return Task.CompletedTask; };
    })
    .AddCookie(StaffAuth.Scheme, o =>
    {
        o.Cookie.Name = "mft_staff"; o.Cookie.HttpOnly = true; o.Cookie.SameSite = SameSiteMode.Strict;
        o.Cookie.SecurePolicy = cfg.GetValue("Miftah:SecureCookies", false) ? CookieSecurePolicy.Always : CookieSecurePolicy.SameAsRequest;
        o.ExpireTimeSpan = TimeSpan.FromHours(8); o.SlidingExpiration = false;
        o.Events.OnRedirectToLogin = c => { c.Response.StatusCode = 401; return Task.CompletedTask; };
        o.Events.OnRedirectToAccessDenied = c => { c.Response.StatusCode = 403; return Task.CompletedTask; };
    });
builder.Services.AddAuthorization();
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = 429;
    o.AddPolicy("otp", c => RateLimitPartition.GetFixedWindowLimiter(c.Connection.RemoteIpAddress?.ToString() ?? "x", _ => new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromMinutes(10) }));
    o.AddPolicy("upload", c => RateLimitPartition.GetFixedWindowLimiter(c.Connection.RemoteIpAddress?.ToString() ?? "x", _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(10) }));
});
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase);
builder.Services.Configure<ForwardedHeadersOptions>(o => { o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto; o.KnownIPNetworks.Clear(); o.KnownProxies.Clear(); });
builder.Services.AddProblemDetails();

var app = builder.Build();

if (cfg.GetValue("Miftah:MigrateOnStart", true))
{
    using var scope = app.Services.CreateScope();
    await scope.ServiceProvider.GetRequiredService<MiftahDb>().Database.MigrateAsync();
    await scope.ServiceProvider.GetRequiredService<KeysDb>().Database.MigrateAsync();
    await scope.ServiceProvider.GetRequiredService<AdminService>().SeedStaffAsync(default);
    if (cfg.GetValue("Miftah:TestEnvironment", true))
    {
        var db = scope.ServiceProvider.GetRequiredService<MiftahDb>();
        if (!await db.PortalUsers.AnyAsync(u => u.Id.StartsWith("PU-DEMO")))
        {
            db.PortalUsers.Add(new PortalUser { Id = "PU-DEMO-OWNER", SyarahAccountId = "SA-100001", SyarahUserId = "SU-100001", Name = "نورة الشهري", Phone = "+966500000101", AccountName = "شركة النخبة للخدمات اللوجستية", Role = "owner", CreatedAt = DateTimeOffset.UtcNow });
            db.PortalUsers.Add(new PortalUser { Id = "PU-DEMO-VIEW", SyarahAccountId = "SA-100001", Name = "سعد (اطلاع فقط)", Phone = "+966500000109", AccountName = "شركة النخبة للخدمات اللوجستية", Role = "viewer", CreatedAt = DateTimeOffset.UtcNow });
            await db.SaveChangesAsync();
        }
    }
}

app.UseForwardedHeaders();
app.Use(async (ctx, next) =>
{
    var h = ctx.Response.Headers;
    h["X-Content-Type-Options"] = "nosniff"; h["Referrer-Policy"] = "same-origin"; h["X-Frame-Options"] = "DENY";
    h["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
    if (ctx.Request.Path.StartsWithSegments("/api")) h["Cache-Control"] = "no-store";
    try { await next(); }
    catch (AppError e)
    {
        ctx.Response.StatusCode = e.Status;
        await ctx.Response.WriteAsJsonAsync(new { error = new { code = e.Code, message = e.Message, details = e.Details } });
    }
    catch (SyarahRuleException e)
    {
        ctx.Response.StatusCode = 422;
        await ctx.Response.WriteAsJsonAsync(new { error = new { code = e.Code, message = e.Message } });
    }
    catch (SyarahUnavailableException e)
    {
        ctx.Response.StatusCode = 503;
        await ctx.Response.WriteAsJsonAsync(new { error = new { code = "syarah_unavailable", message = e.Message + ". طلبك محفوظ، حاول بعد قليل." } });
    }
    catch (BadHttpRequestException)
    {
        ctx.Response.StatusCode = 400;
        await ctx.Response.WriteAsJsonAsync(new { error = new { code = "bad_request", message = "طلب غير صالح" } });
    }
});
// حماية CSRF: طلبات التعديل على الواجهة تحتاج ترويسة مخصصة لا ترسلها النماذج العابرة للمواقع
app.Use(async (ctx, next) =>
{
    if (ctx.Request.Path.StartsWithSegments("/api") && !HttpMethods.IsGet(ctx.Request.Method) && !HttpMethods.IsHead(ctx.Request.Method) && ctx.Request.Headers["X-Miftah"] != "1")
        throw new AppError(403, "csrf", "طلب غير مسموح");
    await next();
});
app.UseDefaultFiles();
app.UseStaticFiles();
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();
// وضع الصيانة: يرفض تعديلات العملاء برسالة، والطلبات تبقى محفوظة في خطوتها
app.Use(async (ctx, next) =>
{
    var p = ctx.Request.Path;
    if (p.StartsWithSegments("/api") && !p.StartsWithSegments("/api/admin") && !p.StartsWithSegments("/api/session") && !HttpMethods.IsGet(ctx.Request.Method))
    {
        var (on, msg) = await ctx.RequestServices.GetRequiredService<Controls>().MaintenanceAsync(ctx.RequestAborted);
        if (on) throw new AppError(503, "maintenance", msg);
    }
    await next();
});

app.MapGet("/health", async (MiftahDb db, CancellationToken ct) => Results.Ok(new { ok = await db.Database.CanConnectAsync(ct), service = "miftah" }));
app.MapGet("/api/config", async (Controls c, CancellationToken ct) =>
{
    var (m, msg) = await c.MaintenanceAsync(ct);
    return Results.Ok(new { testEnvironment = cfg.GetValue("Miftah:TestEnvironment", true), maintenance = m ? msg : null, features = new { registration = await c.FeatureAsync("registration", ct), uploads = await c.FeatureAsync("uploads", ct) }, targetSeconds = 60 });
});
app.MapSessionEndpoints();
app.MapRegistrationEndpoints();
app.MapPortalEndpoints();
app.MapAdminEndpoints();
app.MapGet("/admin", () => Results.Redirect("/admin.html"));
app.MapFallbackToFile("index.html");

app.Run();

public partial class Program;

/// <summary>مفاتيح حماية الكوكيز في قاعدة البيانات حتى تبقى الجلسات بعد إعادة النشر</summary>
public class KeysDb(DbContextOptions<KeysDb> o) : DbContext(o), IDataProtectionKeyContext
{
    public DbSet<Microsoft.AspNetCore.DataProtection.EntityFrameworkCore.DataProtectionKey> DataProtectionKeys => Set<Microsoft.AspNetCore.DataProtection.EntityFrameworkCore.DataProtectionKey>();
}

public static class CustomerSession
{
    /// <summary>جلسة العميل: معرّف جلسة مجهول دائمًا، ومستخدم البوابة بعد فتح الحساب أو الدخول</summary>
    public static async Task<string> EnsureAsync(HttpContext ctx)
    {
        var sid = ctx.User.FindFirstValue("sid");
        if (sid is not null) return sid;
        sid = Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(24)).Replace('+', '-').Replace('/', '_');
        await SignInAsync(ctx, sid, null);
        return sid;
    }
    public static string? Sid(HttpContext ctx) => ctx.User.FindFirstValue("sid");
    public static string? UserId(HttpContext ctx) => ctx.User.FindFirstValue("uid");
    public static async Task SignInAsync(HttpContext ctx, string sid, string? uid)
    {
        var claims = new List<Claim> { new("sid", sid) };
        if (uid is not null) claims.Add(new Claim("uid", uid));
        var p = new ClaimsPrincipal(new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme));
        await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, p);
        ctx.User = p;
    }
}
