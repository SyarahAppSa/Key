using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Syarah.Sandbox;

public class Account
{
    public string Id { get; set; } = "";
    public string CrNumber { get; set; } = "";
    public string Name { get; set; } = "";
    public string? VatNumber { get; set; }
    public string Phone { get; set; } = "";
    public string? Email { get; set; }
    public string? City { get; set; }
    public string? AddressShortCode { get; set; }
    public string Status { get; set; } = "active"; // active | pending_review | suspended
    public string PaymentMode { get; set; } = "prepaid";
    public decimal Balance { get; set; }
    public decimal CreditLimit { get; set; }
    public bool RequireDriver { get; set; }
    public bool RequireNfc { get; set; } = true;
    public DateTimeOffset CreatedAt { get; set; }
}
public class User { public string Id { get; set; } = ""; public string AccountId { get; set; } = ""; public string Name { get; set; } = ""; public string Phone { get; set; } = ""; public string? Email { get; set; } public string Role { get; set; } = "owner"; }
public class Vehicle
{
    public string Id { get; set; } = "";
    public string AccountId { get; set; } = "";
    public string Plate { get; set; } = "";
    public string? Label { get; set; }
    public string FuelType { get; set; } = "";
    public string Status { get; set; } = "active";
    public string? PolicyPeriod { get; set; }
    public decimal? PolicyLiters { get; set; }
    public string? NfcTag { get; set; }
    public string? DriverId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}
public class Driver { public string Id { get; set; } = ""; public string AccountId { get; set; } = ""; public string Name { get; set; } = ""; public string Phone { get; set; } = ""; public string Status { get; set; } = "active"; }
public class Refuel
{
    public string Id { get; set; } = "";
    public string AccountId { get; set; } = "";
    public string VehicleId { get; set; } = "";
    public string? DriverId { get; set; }
    public string StationId { get; set; } = "";
    public string FuelType { get; set; } = "";
    public decimal Liters { get; set; }
    public decimal AmountSar { get; set; }
    public string Status { get; set; } = "";
    public string? DeclineCode { get; set; }
    public DateTimeOffset At { get; set; }
}
public class LinkRequest { public string Id { get; set; } = ""; public string AccountId { get; set; } = ""; public string CodeHash { get; set; } = ""; public DateTimeOffset ExpiresAt { get; set; } public int Attempts { get; set; } public DateTimeOffset? ConfirmedAt { get; set; } }
public class IdemRecord { public string Key { get; set; } = ""; public string Scope { get; set; } = ""; public string RequestHash { get; set; } = ""; public int StatusCode { get; set; } public string? Response { get; set; } public DateTimeOffset At { get; set; } }
public class OutboxMsg { public long Id { get; set; } public string To { get; set; } = ""; public string Body { get; set; } = ""; public DateTimeOffset At { get; set; } }

public class SandboxDb(DbContextOptions<SandboxDb> o) : DbContext(o)
{
    public static string? Schema;
    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<User> Users => Set<User>();
    public DbSet<Vehicle> Vehicles => Set<Vehicle>();
    public DbSet<Driver> Drivers => Set<Driver>();
    public DbSet<Refuel> Refuels => Set<Refuel>();
    public DbSet<LinkRequest> LinkRequests => Set<LinkRequest>();
    public DbSet<IdemRecord> Idem => Set<IdemRecord>();
    public DbSet<OutboxMsg> Outbox => Set<OutboxMsg>();
    protected override void OnModelCreating(ModelBuilder b)
    {
        if (Schema is not null) b.HasDefaultSchema(Schema);
        b.Entity<Account>().HasIndex(x => x.CrNumber).IsUnique();
        b.Entity<Vehicle>().HasIndex(x => x.Plate);
        b.Entity<IdemRecord>().HasKey(x => new { x.Scope, x.Key });
        b.Entity<Refuel>().HasIndex(x => new { x.AccountId, x.At });
    }
}

public record FleetPolicy(bool RequireDriver, bool RequireNfc);
public record CreateAccount(string CrNumber, string Name, string? VatNumber, string Phone, string? Email, string? City, string? AddressShortCode, string? RepName, FleetPolicy? FleetPolicy);
public record ConfirmLink(string? Code);
public record CreateVehicle(string Plate, string FuelType, string? Label);
public record PolicyBody(string Period, decimal Liters);
public record CreateDriver(string Name, string Phone);
public record AssignDriver(string DriverId);
public record RefuelBody(string VehicleId, decimal Liters, string FuelType, string? StationId, string? Token);
public record TopUp(decimal AmountSar);
public record StationRefuel(string VehicleId, decimal Liters);
public record SetStatus(string Status);
public record FaultBody(string Route, string Mode, int Times = 1);

public static class Hash { public static string Of(string s) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(s))); }
public static class Mask { public static string Phone(string? p) => string.IsNullOrEmpty(p) || p.Length < 6 ? "" : p[..4] + new string('•', p.Length - 7) + p[^3..]; }

public static class Fuel
{
    public static readonly string[] Types = ["gasoline91", "gasoline95", "diesel"];
    public static readonly string[] Periods = ["daily", "weekly", "monthly"];
    public static decimal Price(string t) => t switch { "gasoline91" => 2.18m, "gasoline95" => 2.33m, _ => 1.66m };
}

public static class Plate
{
    /// <summary>لوحة سعودية: ١-٣ أحرف عربية و١-٤ أرقام بأي ترتيب ومسافات — تُخزن «حروف ثم أرقام» بأرقام لاتينية</summary>
    public static string? Normalize(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var sb = new StringBuilder(); var digits = new StringBuilder();
        foreach (var ch in raw)
        {
            if (ch is >= '٠' and <= '٩') digits.Append((char)('0' + (ch - '٠')));
            else if (char.IsAsciiDigit(ch)) digits.Append(ch);
            else if (ch is >= 'ء' and <= 'ي' or 'أ' or 'إ' or 'آ') sb.Append(ch switch { 'أ' or 'إ' or 'آ' => 'ا', 'ة' => 'ه', 'ى' => 'ي', _ => ch });
            else if (!char.IsWhiteSpace(ch) && ch != '-') return null;
        }
        if (sb.Length is < 1 or > 3 || digits.Length is < 1 or > 4) return null;
        return string.Join(' ', sb.ToString().ToCharArray()) + " " + digits;
    }
}

public static class Dto
{
    public static object Account(Account a) => new { accountId = a.Id, crNumber = a.CrNumber, name = a.Name, status = a.Status, paymentMode = a.PaymentMode, balanceSar = a.Balance, creditLimitSar = a.CreditLimit, fleetPolicy = new { requireDriver = a.RequireDriver, requireNfc = a.RequireNfc } };
    public static object Vehicle(Vehicle v) => new { id = v.Id, accountId = v.AccountId, plate = v.Plate, label = v.Label, fuelType = v.FuelType, status = v.Status, policy = v.PolicyPeriod is null ? null : new { period = v.PolicyPeriod, liters = v.PolicyLiters }, nfcTag = v.NfcTag is null ? null : "issued", driverId = v.DriverId };
}

public record Condition(string Code, bool Ok, string Message);
public record EligibilityResult(bool Eligible, List<Condition> Conditions, decimal? RemainingLiters);
public static class Eligibility
{
    public static async Task<decimal> UsedAsync(SandboxDb db, Vehicle v)
    {
        if (v.PolicyPeriod is null) return 0;
        var now = DateTimeOffset.UtcNow;
        var start = v.PolicyPeriod switch { "daily" => new DateTimeOffset(now.Date, TimeSpan.Zero), "weekly" => new DateTimeOffset(now.Date.AddDays(-(int)now.DayOfWeek), TimeSpan.Zero), _ => new DateTimeOffset(now.Year, now.Month, 1, 0, 0, 0, TimeSpan.Zero) };
        return await db.Refuels.Where(r => r.VehicleId == v.Id && r.Status == "approved" && r.At >= start).SumAsync(r => (decimal?)r.Liters) ?? 0;
    }
    public static EligibilityResult Check(Account a, Vehicle v, decimal used)
    {
        var c = new List<Condition>
        {
            new("ACCOUNT_ACTIVE", a.Status == "active", a.Status switch { "active" => "الحساب مفعّل", "pending_review" => "الحساب قيد مراجعة سيارة آب", _ => "الحساب موقوف" }),
            new("VEHICLE_ACTIVE", v.Status == "active", v.Status == "active" ? "المركبة مفعّلة" : "المركبة غير مفعّلة"),
            new("FUEL_POLICY", v.PolicyPeriod is not null && v.PolicyLiters > 0, v.PolicyPeriod is null ? "لا يوجد حد وقود للمركبة" : "حد الوقود محدد"),
            new("BALANCE", a.Balance + a.CreditLimit > 0, a.Balance + a.CreditLimit > 0 ? "الرصيد أو الحد الائتماني متاح" : "رصيد المحفظة صفر ولا يوجد حد ائتماني"),
        };
        if (a.RequireNfc) c.Add(new("NFC_TAG", v.NfcTag is not null, v.NfcTag is null ? "لم تُصدر شريحة NFC للمركبة" : "شريحة NFC مُصدرة"));
        if (a.RequireDriver) c.Add(new("DRIVER", v.DriverId is not null, v.DriverId is null ? "سياسة الحساب تشترط ربط سائق بالمركبة" : "سائق مربوط"));
        decimal? remaining = v.PolicyLiters is { } l ? Math.Max(0, l - used) : null;
        if (remaining is not null) c.Add(new("LIMIT_REMAINING", remaining > 0, remaining > 0 ? $"المتبقي من الحد {remaining:0.##} لتر" : "استُهلك حد الفترة الحالية"));
        return new(c.All(x => x.Ok), c, remaining);
    }
    public static string Message(string code) => code switch
    {
        "ACCOUNT_ACTIVE" => "الحساب غير مفعّل", "VEHICLE_ACTIVE" => "المركبة غير مفعّلة", "FUEL_POLICY" => "لا يوجد حد وقود للمركبة",
        "BALANCE" or "INSUFFICIENT_BALANCE" => "الرصيد غير كافٍ", "NFC_TAG" => "لم تُصدر شريحة NFC", "NFC_MISMATCH" => "شريحة NFC لا تطابق المركبة",
        "DRIVER" => "لا يوجد سائق مربوط", "LIMIT_REMAINING" or "LIMIT_EXCEEDED" => "الكمية تتجاوز المتبقي من الحد", "FUEL_TYPE_MISMATCH" => "نوع الوقود لا يطابق المركبة", _ => "مرفوضة",
    };
}

/// <summary>طلبات متساوية الأثر بترويسة Idempotency-Key: نفس المفتاح ونفس الطلب = نفس الرد، ولا يتكرر الإنشاء</summary>
public static class Idem
{
    public static async Task<IResult> RunAsync(SandboxDb db, HttpRequest req, string scope, object body, Func<Task<(int, object)>> run)
    {
        var key = req.Headers["Idempotency-Key"].ToString();
        if (string.IsNullOrEmpty(key)) { var (s0, b0) = await run(); return Results.Json(b0, statusCode: s0); }
        var h = Hash.Of(JsonSerializer.Serialize(body));
        var prev = await db.Idem.FindAsync(scope, key);
        if (prev is not null)
        {
            if (prev.RequestHash != h) return Results.Json(new { code = "IDEMPOTENCY_MISMATCH", message = "المفتاح استُخدم لطلب مختلف" }, statusCode: 409);
            req.HttpContext.Response.Headers["Idempotent-Replay"] = "true";
            return Results.Content(prev.Response ?? "{}", "application/json", Encoding.UTF8, prev.StatusCode);
        }
        var (status, result) = await run();
        // أخطاء الخادم لا تُحفظ حتى يمكن إعادة المحاولة
        if (status < 500)
        {
            db.ChangeTracker.Clear();
            db.Idem.Add(new IdemRecord { Scope = scope, Key = key, RequestHash = h, StatusCode = status, Response = JsonSerializer.Serialize(result, JsonOpts), At = DateTimeOffset.UtcNow });
            try { await db.SaveChangesAsync(); } catch (DbUpdateException) { /* سباق نادر لنفس المفتاح */ }
        }
        return Results.Json(result, statusCode: status);
    }
    static readonly JsonSerializerOptions JsonOpts = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
}

/// <summary>أعطال محقونة للتجربة: «after_commit» يُنفذ الطلب ثم يقطع الاتصال (لاختبار الاستئناف بلا تكرار)</summary>
public static class Faults
{
    static readonly ConcurrentDictionary<string, (string Mode, int Times)> Map = new();
    public static void Add(string route, string mode, int times) => Map[route] = (mode, times);
    public static void Clear() => Map.Clear();
    public static bool Consume(string route, out string mode)
    {
        mode = "";
        foreach (var (k, v) in Map)
        {
            if (!System.Text.RegularExpressions.Regex.IsMatch(route, "^" + k + "$")) continue;
            if (v.Times <= 1) Map.TryRemove(k, out _); else Map[k] = (v.Mode, v.Times - 1);
            mode = v.Mode; return true;
        }
        return false;
    }
}

public static class Seed
{
    public static async Task RunAsync(SandboxDb db)
    {
        if (await db.Accounts.AnyAsync()) return;
        var now = DateTimeOffset.UtcNow;
        // حساب قائم بأسطول (لبوابة العميل والتقارير) — بيانات اصطناعية
        db.Accounts.Add(new Account { Id = "SA-100001", CrNumber = "1010246810", Name = "شركة النخبة للخدمات اللوجستية", Phone = "+966500000101", Email = "noura@alnukhba.example", City = "الرياض", Status = "active", PaymentMode = "credit", Balance = 18500, CreditLimit = 50000, RequireNfc = true, CreatedAt = now.AddYears(-2) });
        db.Users.Add(new User { Id = "SU-100001", AccountId = "SA-100001", Name = "نورة الشهري", Phone = "+966500000101", Email = "noura@alnukhba.example", Role = "owner" });
        // حساب قائم لتجربة «التحقق والربط» بدل إنشاء حساب مكرر
        db.Accounts.Add(new Account { Id = "SA-100002", CrNumber = "1010000001", Name = "شركة الرواد للتوزيع", Phone = "+966500000301", Email = "khaled@alruwad.example", City = "الرياض", Status = "active", Balance = 2400, RequireNfc = true, CreatedAt = now.AddYears(-1) });
        db.Users.Add(new User { Id = "SU-100002", AccountId = "SA-100002", Name = "خالد العتيبي", Phone = "+966500000301", Role = "owner" });
        string[] letters = ["ا ب ح", "د ر س", "ص ط ع", "ق ك ل", "م ن هـ", "و ي ب", "ح د ر", "س ص ط"];
        string[] fuels = ["diesel", "gasoline91", "gasoline95"];
        var rnd = new Random(7);
        for (var i = 0; i < 12; i++)
        {
            var v = new Vehicle
            {
                Id = $"SV-{2000001 + i}", AccountId = "SA-100001", Plate = Plate.Normalize($"{letters[i % letters.Length].Replace("هـ", "ه")} {1200 + i * 7}")!, FuelType = fuels[i % 3], Label = i < 4 ? "فرع جدة" : "فرع الرياض",
                Status = i == 11 ? "inactive" : "active", PolicyPeriod = i % 3 == 0 ? "daily" : i % 3 == 1 ? "weekly" : "monthly", PolicyLiters = i % 3 == 0 ? 80 : i % 3 == 1 ? 400 : 1500,
                NfcTag = i == 10 ? null : $"NFC-SEED{i:00}", DriverId = i < 6 ? $"SD-30000{i}" : null, CreatedAt = now.AddMonths(-6),
            };
            db.Vehicles.Add(v);
            if (i < 6) db.Drivers.Add(new Driver { Id = $"SD-30000{i}", AccountId = "SA-100001", Name = $"سائق تجريبي {i + 1}", Phone = $"+96650000{2000 + i}" });
            for (var d = 1; d <= 20; d++)
                if (v.Status == "active" && rnd.Next(3) == 0)
                {
                    var l = rnd.Next(25, 70);
                    db.Refuels.Add(new Refuel { Id = $"TX-S{i:00}{d:00}", AccountId = "SA-100001", VehicleId = v.Id, DriverId = v.DriverId, StationId = i < 4 ? "ST-JED-004" : "ST-RUH-001", FuelType = v.FuelType, Liters = l, AmountSar = Math.Round(l * Fuel.Price(v.FuelType), 2), Status = "approved", At = now.AddDays(-d).AddHours(-rnd.Next(1, 10)) });
                }
        }
        db.Refuels.Add(new Refuel { Id = "TX-DECLINED1", AccountId = "SA-100001", VehicleId = "SV-2000011", StationId = "ST-RUH-001", FuelType = "gasoline95", Liters = 40, Status = "declined", DeclineCode = "NFC_TAG", At = now.AddHours(-5) });
        await db.SaveChangesAsync();
    }
}

public static class Station
{
    public static async Task<(int, object)> RefuelAsync(SandboxDb db, RefuelBody body, bool fromStation)
    {
        var v = await db.Vehicles.FindAsync(body.VehicleId);
        if (v is null) return (404, new { code = "NOT_FOUND", message = "المركبة غير موجودة" });
        var a = (await db.Accounts.FindAsync(v.AccountId))!;
        var el = Eligibility.Check(a, v, await Eligibility.UsedAsync(db, v));
        string? decline = el.Conditions.FirstOrDefault(c => !c.Ok)?.Code;
        if (decline is null && a.RequireNfc && body.Token != v.NfcTag) decline = "NFC_MISMATCH";
        if (decline is null && body.FuelType != v.FuelType) decline = "FUEL_TYPE_MISMATCH";
        var amount = Math.Round(body.Liters * Fuel.Price(v.FuelType), 2);
        if (decline is null && el.RemainingLiters is { } rem && body.Liters > rem) decline = "LIMIT_EXCEEDED";
        if (decline is null && a.Balance + a.CreditLimit < amount) decline = "INSUFFICIENT_BALANCE";
        var tx = new Refuel
        {
            Id = "TX-" + System.Security.Cryptography.RandomNumberGenerator.GetInt32(10000000, 99999999), AccountId = a.Id, VehicleId = v.Id, DriverId = v.DriverId,
            StationId = body.StationId ?? "ST-RUH-001", FuelType = body.FuelType, Liters = body.Liters, AmountSar = decline is null ? amount : 0,
            Status = decline is null ? "approved" : "declined", DeclineCode = decline, At = DateTimeOffset.UtcNow,
        };
        if (decline is null) a.Balance -= amount;
        db.Refuels.Add(tx); await db.SaveChangesAsync();
        return (decline is null ? 201 : 422, new { transactionId = tx.Id, status = tx.Status, declineCode = decline, message = decline is null ? "تمت التعبئة" : Eligibility.Message(decline), liters = tx.Liters, amountSar = tx.AmountSar, balanceSar = a.Balance, code = decline });
    }
}
