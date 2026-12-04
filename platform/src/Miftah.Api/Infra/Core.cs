using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Miftah.Api.Data;

namespace Miftah.Api.Infra;

/// <summary>خطأ موجّه للعميل برمز ورسالة عربية</summary>
public class AppError(int status, string code, string message, object? details = null) : Exception(message)
{
    public int Status { get; } = status; public string Code { get; } = code; public object? Details { get; } = details;
}

public static class Ids
{
    const string Alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    public static string Short(string prefix, int len = 6) => prefix + new string(RandomNumberGenerator.GetBytes(len).Select(b => Alphabet[b % Alphabet.Length]).ToArray());
    public static string Sha256(byte[] b) => Convert.ToHexString(SHA256.HashData(b)).ToLowerInvariant();
    public static string Sha256(string s) => Sha256(Encoding.UTF8.GetBytes(s));
    public static string Hmac(string secret, string s) => Convert.ToHexString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(s))).ToLowerInvariant();
    public static string MaskPhone(string? p) => string.IsNullOrEmpty(p) || p.Length < 7 ? "" : p[..4] + new string('•', p.Length - 7) + p[^3..];
    public static string MaskEmail(string? e) => string.IsNullOrEmpty(e) || !e.Contains('@') ? "" : e[0] + "•••@" + e.Split('@')[1];
    /// <summary>جوال سعودي بصيغة دولية +9665XXXXXXXX</summary>
    public static string? NormalizePhone(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var d = new string(Arabic.LatinDigits(raw).Where(char.IsAsciiDigit).ToArray());
        if (d.StartsWith("00966")) d = d[5..]; else if (d.StartsWith("966")) d = d[3..]; else if (d.StartsWith('0')) d = d[1..];
        return d.Length == 9 && d.StartsWith('5') ? "+966" + d : null;
    }
}

/// <summary>
/// تخزين المستندات الخاص: كل ملف مشفّر بـ AES-256-GCM بمفتاح من الإعدادات (مدير الأسرار في الإنتاج)،
/// لا يُخدم مباشرة من الويب، ويُقرأ فقط عبر الخادم بعد التحقق من الملكية.
/// </summary>
public interface IDocumentStore
{
    Task<string> PutAsync(byte[] data, CancellationToken ct);
    Task<byte[]> GetAsync(string key, CancellationToken ct);
    Task DeleteAsync(string key, CancellationToken ct);
    Task<bool> HealthyAsync(CancellationToken ct);
}
public class EncryptedFileStore : IDocumentStore
{
    readonly string root; readonly byte[] key;
    public EncryptedFileStore(IConfiguration cfg)
    {
        root = cfg["Storage:Path"] ?? Path.Combine(AppContext.BaseDirectory, ".data", "documents");
        Directory.CreateDirectory(root);
        var k = cfg["Storage:Key"];
        key = string.IsNullOrEmpty(k) ? SHA256.HashData(Encoding.UTF8.GetBytes(cfg["Miftah:Secret"] ?? "dev-secret")) : Convert.FromBase64String(k);
        if (key.Length != 32) throw new InvalidOperationException("Storage:Key must be 32 bytes base64");
    }
    string PathOf(string k) => Path.Combine(root, k[..2], k);
    public async Task<string> PutAsync(byte[] data, CancellationToken ct)
    {
        var id = Guid.NewGuid().ToString("N");
        var nonce = RandomNumberGenerator.GetBytes(12); var tag = new byte[16]; var cipher = new byte[data.Length];
        using (var aes = new AesGcm(key, 16)) aes.Encrypt(nonce, data, cipher, tag, Encoding.UTF8.GetBytes(id));
        Directory.CreateDirectory(Path.GetDirectoryName(PathOf(id))!);
        await File.WriteAllBytesAsync(PathOf(id), [.. nonce, .. tag, .. cipher], ct);
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(PathOf(id), UnixFileMode.UserRead | UnixFileMode.UserWrite);
        return id;
    }
    public async Task<byte[]> GetAsync(string id, CancellationToken ct)
    {
        var all = await File.ReadAllBytesAsync(PathOf(id), ct);
        var plain = new byte[all.Length - 28];
        using var aes = new AesGcm(key, 16);
        aes.Decrypt(all.AsSpan(0, 12), all.AsSpan(28), all.AsSpan(12, 16), plain, Encoding.UTF8.GetBytes(id));
        return plain;
    }
    public Task DeleteAsync(string id, CancellationToken ct) { File.Delete(PathOf(id)); return Task.CompletedTask; }
    public async Task<bool> HealthyAsync(CancellationToken ct)
    {
        try { var k = await PutAsync([1, 2, 3], ct); var ok = (await GetAsync(k, ct)).Length == 3; await DeleteAsync(k, ct); return ok; } catch { return false; }
    }
}

/// <summary>الرسائل الصادرة (SMS/بريد/واتساب) عبر صندوق صادر بمفتاح منع تكرار؛ مرسل الخلفية يسلّمها ويعيد المحاولة</summary>
public class Outbox(MiftahDb db)
{
    public async Task<bool> EnqueueAsync(string dedupeKey, string channel, string to, string body, string? subject, CancellationToken ct)
    {
        if (await db.Outbox.AnyAsync(x => x.DedupeKey == dedupeKey, ct)) return false;
        db.Outbox.Add(new OutboxMessage { DedupeKey = dedupeKey, Channel = channel, To = to, Body = body, Subject = subject, CreatedAt = DateTimeOffset.UtcNow });
        try { await db.SaveChangesAsync(ct); return true; }
        catch (DbUpdateException) { db.ChangeTracker.Clear(); return false; }
    }
}

public interface IMessageSender { Task SendAsync(OutboxMessage m, CancellationToken ct); }
/// <summary>بيئة الاختبار: الرسالة تُعتبر مُرسلة وتظهر في صندوق الرسائل التجريبي. في الإنتاج: مزود SMS وبريد وواتساب (مطلوب من الفريق)</summary>
public class TestInboxSender : IMessageSender { public Task SendAsync(OutboxMessage m, CancellationToken ct) => Task.CompletedTask; }

public class OutboxWorker(IServiceScopeFactory sf, ILogger<OutboxWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try { await RunOnceAsync(sf, ct); } catch (Exception e) when (!ct.IsCancellationRequested) { log.LogWarning(e, "outbox loop"); }
            await Task.Delay(TimeSpan.FromSeconds(1), ct).ContinueWith(_ => { });
        }
    }
    public static async Task<int> RunOnceAsync(IServiceScopeFactory sf, CancellationToken ct)
    {
        using var scope = sf.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<MiftahDb>();
        var sender = scope.ServiceProvider.GetRequiredService<IMessageSender>();
        var controls = scope.ServiceProvider.GetRequiredService<Controls>();
        if (!await controls.FeatureAsync("sending", ct)) return 0;
        var due = await db.Outbox.Where(x => x.Status == "pending" && x.Attempts < 5).OrderBy(x => x.Id).Take(20).ToListAsync(ct);
        foreach (var m in due)
        {
            m.Attempts++;
            try { await sender.SendAsync(m, ct); m.Status = "sent"; m.SentAt = DateTimeOffset.UtcNow; m.Error = null; }
            catch (Exception e) { m.Error = e.Message; if (m.Attempts >= 5) m.Status = "failed"; }
        }
        await db.SaveChangesAsync(ct);
        return due.Count;
    }
}

/// <summary>رموز التحقق: تُخزن كبصمة، صلاحية ١٠ دقائق، ٥ محاولات، ومهلة إعادة إرسال</summary>
public class OtpService(MiftahDb db, Outbox outbox, IConfiguration cfg)
{
    readonly string secret = cfg["Miftah:Secret"] ?? "dev-secret";
    public async Task<Guid> SendAsync(string purpose, string phone, Guid? regId, CancellationToken ct)
    {
        var since = DateTimeOffset.UtcNow.AddSeconds(-cfg.GetValue("Otp:CooldownSeconds", 30));
        if (await db.Otps.AnyAsync(o => o.Target == phone && o.CreatedAt > since, ct))
            throw new AppError(429, "otp_cooldown", "أرسلنا رمزًا قبل لحظات. انتظر قليلًا ثم أعد الإرسال.");
        var hourAgo = DateTimeOffset.UtcNow.AddHours(-1);
        if (await db.Otps.CountAsync(o => o.Target == phone && o.CreatedAt > hourAgo, ct) >= cfg.GetValue("Otp:MaxPerHour", 6))
            throw new AppError(429, "otp_limit", "تجاوزت عدد الرموز المسموح خلال ساعة. حاول لاحقًا.");
        var code = RandomNumberGenerator.GetInt32(100000, 999999).ToString();
        var o = new OtpChallenge { Id = Guid.NewGuid(), Purpose = purpose, Target = phone, RegistrationId = regId, CodeHash = Ids.Hmac(secret, code), ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(10), CreatedAt = DateTimeOffset.UtcNow };
        db.Otps.Add(o); await db.SaveChangesAsync(ct);
        await outbox.EnqueueAsync("otp:" + o.Id, "sms", phone, $"رمز التحقق في مفتاح من سيارة آب: {code}. لا تشاركه مع أحد.", null, ct);
        return o.Id;
    }
    public async Task<OtpChallenge> VerifyAsync(Guid id, string purpose, string code, CancellationToken ct)
    {
        var o = await db.Otps.FirstOrDefaultAsync(x => x.Id == id && x.Purpose == purpose, ct) ?? throw new AppError(404, "otp_not_found", "اطلب رمزًا جديدًا");
        if (o.ConsumedAt is not null) return o;
        if (o.ExpiresAt < DateTimeOffset.UtcNow) throw new AppError(422, "otp_expired", "انتهت صلاحية الرمز، اطلب رمزًا جديدًا");
        if (o.Attempts >= 5) throw new AppError(422, "otp_locked", "تجاوزت عدد المحاولات، اطلب رمزًا جديدًا");
        o.Attempts++;
        if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(Ids.Hmac(secret, Arabic.LatinDigits(code.Trim()))), Encoding.UTF8.GetBytes(o.CodeHash)))
        {
            await db.SaveChangesAsync(ct);
            throw new AppError(422, "otp_invalid", $"الرمز غير صحيح. باقي {5 - o.Attempts} محاولات");
        }
        o.ConsumedAt = DateTimeOffset.UtcNow; await db.SaveChangesAsync(ct);
        return o;
    }
}

/// <summary>مفاتيح التشغيل من لوحة الطوارئ: إيقاف ميزة، وضع الصيانة، المزود المفضل للذكاء</summary>
public class Controls(MiftahDb db)
{
    public static readonly string[] Features = ["registration", "uploads", "reading", "sending", "assist_ai", "reports"];
    public async Task<bool> FeatureAsync(string f, CancellationToken ct = default) =>
        (await db.Controls.AsNoTracking().FirstOrDefaultAsync(x => x.Key == "feature." + f, ct))?.Value != "off";
    public async Task<string?> GetAsync(string key, CancellationToken ct = default) => (await db.Controls.AsNoTracking().FirstOrDefaultAsync(x => x.Key == key, ct))?.Value;
    public async Task SetAsync(string key, string value, string reason, string by, CancellationToken ct = default)
    {
        var c = await db.Controls.FindAsync([key], ct);
        if (c is null) db.Controls.Add(c = new ControlFlag { Key = key });
        c.Value = value; c.Reason = reason; c.UpdatedBy = by; c.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
    }
    public async Task<(bool On, string Message)> MaintenanceAsync(CancellationToken ct = default)
    {
        var v = await GetAsync("maintenance", ct);
        return (v is not null && v != "off", v is not null && v != "off" ? v : "");
    }
}

public class AuditLog(MiftahDb db)
{
    public async Task WriteAsync(string actor, string? role, string action, string? target, string? reason, string result = "ok", string? detail = null, CancellationToken ct = default)
    {
        db.Audit.Add(new AuditEntry { At = DateTimeOffset.UtcNow, Actor = actor, Role = role, Action = action, Target = target, Reason = reason, Result = result, Detail = detail });
        await db.SaveChangesAsync(ct);
    }
}
