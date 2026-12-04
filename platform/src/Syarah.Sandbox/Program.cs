// محاكي بيئة اختبار سيارة آب: خدمة مستقلة بقاعدة بيانات خاصة وواجهة REST.
// يمثل العقد الذي تحتاجه «مفتاح» من سيارة آب (docs/SYARAH_API_CONTRACT.md). عند توفر بيئة الاختبار الحقيقية
// يُستبدل عنوان هذه الخدمة ومفتاحها فقط في إعدادات مفتاح (Syarah__BaseUrl و Syarah__ApiKey).
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Syarah.Sandbox;

var builder = WebApplication.CreateBuilder(args);
// مخطط اختياري لمشاركة قاعدة واحدة مع مفتاح في بيئة اختبار رخيصة (Sandbox:Schema=sandbox)
SandboxDb.Schema = builder.Configuration["Sandbox:Schema"];
builder.Services.AddDbContext<SandboxDb>(o => o.UseNpgsql(builder.Configuration.GetConnectionString("Sandbox")
    ?? "Host=localhost;Database=syarah_sandbox;Username=miftah;Password=miftah"));
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase);
var app = builder.Build();

using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<SandboxDb>();
    if (SandboxDb.Schema is { } schema)
    {
        await db.Database.ExecuteSqlRawAsync($"CREATE SCHEMA IF NOT EXISTS \"{schema}\"");
        var exists = await db.Database.SqlQueryRaw<int>($"SELECT count(*)::int AS \"Value\" FROM information_schema.tables WHERE table_schema = '{schema}'").SingleAsync();
        if (exists == 0) await Microsoft.EntityFrameworkCore.Infrastructure.AccessorExtensions.GetService<Microsoft.EntityFrameworkCore.Storage.IRelationalDatabaseCreator>(db.Database).CreateTablesAsync();
    }
    else await db.Database.EnsureCreatedAsync();
    await Seed.RunAsync(db);
}

var apiKey = app.Configuration["Sandbox:ApiKey"] ?? "sandbox-test-key";
var allowDev = app.Configuration.GetValue("Sandbox:DevEndpoints", true);

app.MapGet("/health", () => Results.Ok(new { ok = true, service = "syarah-sandbox" }));

// كل مسارات v1 تتطلب مفتاح الربط
app.Use(async (ctx, next) =>
{
    if (ctx.Request.Path.StartsWithSegments("/v1") &&
        !CryptographicOperations.FixedTimeEquals(System.Text.Encoding.UTF8.GetBytes(ctx.Request.Headers["X-Api-Key"].ToString()), System.Text.Encoding.UTF8.GetBytes(apiKey)))
    {
        ctx.Response.StatusCode = 401;
        await ctx.Response.WriteAsJsonAsync(new { code = "UNAUTHORIZED", message = "مفتاح الربط غير صحيح" });
        return;
    }
    // حقن الأعطال للتجربة: ترويسة X-Sandbox-Fault=timeout|500 على أي طلب
    var fault = ctx.Request.Headers["X-Sandbox-Fault"].ToString();
    if (allowDev && fault == "500") { ctx.Response.StatusCode = 500; await ctx.Response.WriteAsJsonAsync(new { code = "INTERNAL", message = "عطل محاكى" }); return; }
    if (allowDev && Faults.Consume(ctx.Request.Method + " " + ctx.Request.Path.Value, out var mode))
    {
        // «نُفّذ ثم ضاع الرد»: ننفذ الطلب فعلًا ونرمي رده ونعيد 503 — لاختبار أن الاستئناف لا يكرر الإنشاء
        if (mode == "after_commit")
        {
            var original = ctx.Response.Body; using var sink = new MemoryStream(); ctx.Response.Body = sink;
            await next();
            ctx.Response.Body = original; ctx.Response.Clear(); ctx.Response.StatusCode = 503;
            await ctx.Response.WriteAsJsonAsync(new { code = "UNAVAILABLE", message = "انقطع الاتصال بعد التنفيذ (محاكاة)" });
            return;
        }
        ctx.Response.StatusCode = 503; await ctx.Response.WriteAsJsonAsync(new { code = "UNAVAILABLE", message = "الخدمة غير متاحة مؤقتًا (محاكاة)" }); return;
    }
    await next();
});

var v1 = app.MapGroup("/v1");

// ---------- الحسابات ----------
v1.MapGet("/accounts/lookup", async (string cr, SandboxDb db) =>
{
    var a = await db.Accounts.FirstOrDefaultAsync(x => x.CrNumber == cr);
    return a is null ? Results.Ok(new { exists = false })
        : Results.Ok(new { exists = true, accountId = a.Id, status = a.Status, maskedPhone = Mask.Phone(a.Phone), name = a.Name });
});

v1.MapPost("/accounts", async (HttpRequest req, CreateAccount body, SandboxDb db) =>
    await Idem.RunAsync(db, req, "create_account", body, async () =>
    {
        if (string.IsNullOrWhiteSpace(body.CrNumber) || body.CrNumber.Length != 10) return (422, (object)new { code = "INVALID_CR", message = "رقم السجل غير صالح" });
        if (await db.Accounts.AnyAsync(x => x.CrNumber == body.CrNumber))
            return (409, new { code = "ACCOUNT_EXISTS", message = "يوجد حساب لهذا السجل", accountId = (await db.Accounts.FirstAsync(x => x.CrNumber == body.CrNumber)).Id });
        var a = new Account
        {
            Id = "SA-" + RandomNumberGenerator.GetInt32(100000, 999999), CrNumber = body.CrNumber, Name = body.Name, VatNumber = body.VatNumber,
            Phone = body.Phone, Email = body.Email, City = body.City, AddressShortCode = body.AddressShortCode,
            // سجلات تبدأ بـ7 (اصطناعيًا) تحتاج مراجعة يدوية في سيارة آب
            Status = body.CrNumber.StartsWith('7') ? "pending_review" : "active",
            PaymentMode = "prepaid", Balance = 0, CreditLimit = 0,
            RequireDriver = body.FleetPolicy?.RequireDriver ?? false, RequireNfc = body.FleetPolicy?.RequireNfc ?? true,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        var u = new User { Id = "SU-" + RandomNumberGenerator.GetInt32(100000, 999999), AccountId = a.Id, Name = body.RepName ?? body.Name, Phone = body.Phone, Email = body.Email, Role = "owner" };
        db.Accounts.Add(a); db.Users.Add(u);
        await db.SaveChangesAsync();
        return (201, new { accountId = a.Id, userId = u.Id, status = a.Status, requireDriver = a.RequireDriver, requireNfc = a.RequireNfc });
    }));

v1.MapGet("/accounts/{id}", async (string id, SandboxDb db) =>
    await db.Accounts.FindAsync(id) is { } a ? Results.Ok(Dto.Account(a)) : Results.NotFound(new { code = "NOT_FOUND", message = "الحساب غير موجود" }));

// التحقق والربط لحساب قائم: رمز يُرسل لجوال الحساب المسجل في سيارة آب (لا لجوال طالب الربط)
v1.MapPost("/accounts/{id}/link-requests", async (string id, SandboxDb db) =>
{
    var a = await db.Accounts.FindAsync(id);
    if (a is null) return Results.NotFound(new { code = "NOT_FOUND", message = "الحساب غير موجود" });
    var code = RandomNumberGenerator.GetInt32(100000, 999999).ToString();
    var lr = new LinkRequest { Id = "LR-" + Guid.NewGuid().ToString("N")[..10], AccountId = id, CodeHash = Hash.Of(code), ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(10) };
    db.LinkRequests.Add(lr);
    db.Outbox.Add(new OutboxMsg { To = a.Phone, Body = $"رمز ربط حسابك في سيارة آب مع مفتاح: {code}", At = DateTimeOffset.UtcNow });
    await db.SaveChangesAsync();
    return Results.Ok(new { requestId = lr.Id, sentTo = Mask.Phone(a.Phone), expiresAt = lr.ExpiresAt });
});
v1.MapPost("/link-requests/{rid}/confirm", async (string rid, ConfirmLink body, SandboxDb db) =>
{
    var lr = await db.LinkRequests.FindAsync(rid);
    if (lr is null || lr.ExpiresAt < DateTimeOffset.UtcNow || lr.Attempts >= 5) return Results.UnprocessableEntity(new { code = "LINK_EXPIRED", message = "انتهت صلاحية الرمز، اطلب رمزًا جديدًا" });
    lr.Attempts++;
    if (lr.ConfirmedAt is null && Hash.Of(body.Code ?? "") != lr.CodeHash) { await db.SaveChangesAsync(); return Results.UnprocessableEntity(new { code = "LINK_CODE_INVALID", message = "الرمز غير صحيح" }); }
    lr.ConfirmedAt ??= DateTimeOffset.UtcNow;
    var u = await db.Users.FirstAsync(x => x.AccountId == lr.AccountId && x.Role == "owner");
    await db.SaveChangesAsync();
    return Results.Ok(new { accountId = lr.AccountId, userId = u.Id });
});

v1.MapPatch("/accounts/{id}/fleet-policy", async (string id, FleetPolicy body, SandboxDb db) =>
{
    var a = await db.Accounts.FindAsync(id);
    if (a is null) return Results.NotFound(new { code = "NOT_FOUND", message = "الحساب غير موجود" });
    a.RequireDriver = body.RequireDriver; a.RequireNfc = body.RequireNfc;
    await db.SaveChangesAsync();
    return Results.Ok(Dto.Account(a));
});

v1.MapGet("/accounts/{id}/wallet", async (string id, SandboxDb db) =>
    await db.Accounts.FindAsync(id) is { } a ? Results.Ok(new { balanceSar = a.Balance, creditLimitSar = a.CreditLimit, paymentMode = a.PaymentMode }) : Results.NotFound());

// ---------- المركبات والسياسات ----------
v1.MapGet("/accounts/{id}/vehicles", async (string id, SandboxDb db) =>
    Results.Ok(await db.Vehicles.Where(v => v.AccountId == id).OrderBy(v => v.CreatedAt).Select(v => Dto.Vehicle(v)).ToListAsync()));

v1.MapPost("/accounts/{id}/vehicles", async (string id, HttpRequest req, CreateVehicle body, SandboxDb db) =>
    await Idem.RunAsync(db, req, "create_vehicle:" + id, body, async () =>
    {
        var a = await db.Accounts.FindAsync(id);
        if (a is null) return (404, (object)new { code = "NOT_FOUND", message = "الحساب غير موجود" });
        if (a.Status == "suspended") return (422, new { code = "ACCOUNT_SUSPENDED", message = "الحساب موقوف" });
        var plate = Plate.Normalize(body.Plate);
        if (plate is null) return (422, new { code = "INVALID_PLATE", message = "رقم اللوحة غير صالح" });
        if (await db.Vehicles.AnyAsync(v => v.Plate == plate && v.Status != "removed"))
            return (409, new { code = "PLATE_EXISTS", message = "اللوحة مسجلة مسبقًا", vehicleId = (await db.Vehicles.FirstAsync(v => v.Plate == plate)).Id });
        if (!Fuel.Types.Contains(body.FuelType)) return (422, new { code = "INVALID_FUEL", message = "نوع الوقود غير مدعوم" });
        var v = new Vehicle { Id = "SV-" + RandomNumberGenerator.GetInt32(1000000, 9999999), AccountId = id, Plate = plate, FuelType = body.FuelType, Label = body.Label, Status = "active", CreatedAt = DateTimeOffset.UtcNow };
        db.Vehicles.Add(v);
        await db.SaveChangesAsync();
        return (201, Dto.Vehicle(v));
    }));

v1.MapPut("/vehicles/{vid}/fuel-policy", async (string vid, PolicyBody body, SandboxDb db) =>
{
    var v = await db.Vehicles.FindAsync(vid);
    if (v is null) return Results.NotFound(new { code = "NOT_FOUND", message = "المركبة غير موجودة" });
    if (!Fuel.Periods.Contains(body.Period)) return Results.UnprocessableEntity(new { code = "INVALID_PERIOD", message = "الفترة يجب أن تكون daily أو weekly أو monthly" });
    var max = body.Period switch { "daily" => 500, "weekly" => 2500, _ => 10000 };
    if (body.Liters <= 0 || body.Liters > max) return Results.UnprocessableEntity(new { code = "LIMIT_OUT_OF_RANGE", message = $"الحد بين 1 و{max} لتر لهذه الفترة" });
    v.PolicyPeriod = body.Period; v.PolicyLiters = body.Liters;
    await db.SaveChangesAsync();
    return Results.Ok(Dto.Vehicle(v));
});
v1.MapPost("/vehicles/{vid}/nfc-tag", async (string vid, SandboxDb db) =>
{
    var v = await db.Vehicles.FindAsync(vid);
    if (v is null) return Results.NotFound();
    v.NfcTag ??= "NFC-" + Convert.ToHexString(RandomNumberGenerator.GetBytes(4));
    await db.SaveChangesAsync();
    return Results.Ok(new { tag = v.NfcTag, status = "issued" });
});

// ---------- السائقون ----------
v1.MapGet("/accounts/{id}/drivers", async (string id, SandboxDb db) =>
    Results.Ok(await db.Drivers.Where(d => d.AccountId == id).Select(d => new { id = d.Id, name = d.Name, phone = Mask.Phone(d.Phone), status = d.Status }).ToListAsync()));
v1.MapPost("/accounts/{id}/drivers", async (string id, HttpRequest req, CreateDriver body, SandboxDb db) =>
    await Idem.RunAsync(db, req, "create_driver:" + id, body, async () =>
    {
        if (await db.Accounts.FindAsync(id) is null) return (404, (object)new { code = "NOT_FOUND", message = "الحساب غير موجود" });
        var existing = await db.Drivers.FirstOrDefaultAsync(d => d.AccountId == id && d.Phone == body.Phone);
        if (existing is not null) return (200, new { id = existing.Id, name = existing.Name, status = existing.Status, existing = true });
        var d = new Driver { Id = "SD-" + RandomNumberGenerator.GetInt32(100000, 999999), AccountId = id, Name = body.Name, Phone = body.Phone, Status = "active" };
        db.Drivers.Add(d); await db.SaveChangesAsync();
        return (201, new { id = d.Id, name = d.Name, status = d.Status, existing = false });
    }));
v1.MapPut("/vehicles/{vid}/driver", async (string vid, AssignDriver body, SandboxDb db) =>
{
    var v = await db.Vehicles.FindAsync(vid);
    var d = await db.Drivers.FindAsync(body.DriverId);
    if (v is null || d is null || d.AccountId != v.AccountId) return Results.UnprocessableEntity(new { code = "INVALID_DRIVER", message = "السائق أو المركبة غير صحيحة" });
    v.DriverId = d.Id; await db.SaveChangesAsync();
    return Results.Ok(Dto.Vehicle(v));
});

// ---------- الأهلية والتعبئة ----------
v1.MapGet("/vehicles/{vid}/eligibility", async (string vid, SandboxDb db) =>
{
    var v = await db.Vehicles.FindAsync(vid);
    if (v is null) return Results.NotFound(new { code = "NOT_FOUND", message = "المركبة غير موجودة" });
    var a = (await db.Accounts.FindAsync(v.AccountId))!;
    return Results.Ok(Eligibility.Check(a, v, await Eligibility.UsedAsync(db, v)));
});

v1.MapPost("/refuels", async (HttpRequest req, RefuelBody body, SandboxDb db) =>
    await Idem.RunAsync(db, req, "refuel", body, () => Station.RefuelAsync(db, body, false)));

v1.MapGet("/accounts/{id}/transactions", async (string id, DateTimeOffset? from, DateTimeOffset? to, SandboxDb db) =>
{
    var f = from ?? DateTimeOffset.UtcNow.AddDays(-30); var t = to ?? DateTimeOffset.UtcNow.AddMinutes(1);
    return Results.Ok(await db.Refuels.Where(r => r.AccountId == id && r.At >= f && r.At < t).OrderByDescending(r => r.At)
        .Select(r => new { id = r.Id, vehicleId = r.VehicleId, driverId = r.DriverId, stationId = r.StationId, fuelType = r.FuelType, liters = r.Liters, amountSar = r.AmountSar, status = r.Status, declineCode = r.DeclineCode, at = r.At }).ToListAsync());
});

// ---------- أدوات بيئة الاختبار فقط ----------
if (allowDev)
{
    var dev = app.MapGroup("/sandbox");
    dev.MapGet("/outbox", async (SandboxDb db) => Results.Ok(await db.Outbox.OrderByDescending(x => x.Id).Take(50).ToListAsync()));
    dev.MapPost("/accounts/{id}/topup", async (string id, TopUp body, SandboxDb db) =>
    {
        var a = await db.Accounts.FindAsync(id); if (a is null) return Results.NotFound();
        a.Balance += body.AmountSar; await db.SaveChangesAsync();
        return Results.Ok(new { balanceSar = a.Balance });
    });
    dev.MapPost("/accounts/{id}/status", async (string id, SetStatus body, SandboxDb db) =>
    {
        var a = await db.Accounts.FindAsync(id); if (a is null) return Results.NotFound();
        a.Status = body.Status; await db.SaveChangesAsync(); return Results.Ok(Dto.Account(a));
    });
    // محاكاة جهاز المحطة: يقرأ شريحة المركبة ونوع وقودها ثم يطلب التعبئة عبر نفس قواعد الأهلية
    dev.MapPost("/station/refuel", async (HttpRequest req, StationRefuel body, SandboxDb db) =>
        await Idem.RunAsync(db, req, "station_refuel", body, async () =>
        {
            var v = await db.Vehicles.FindAsync(body.VehicleId);
            if (v is null) return (404, (object)new { code = "NOT_FOUND", message = "المركبة غير موجودة" });
            return await Station.RefuelAsync(db, new RefuelBody(v.Id, body.Liters, v.FuelType, "ST-TEST-001", v.NfcTag), true);
        }));
    dev.MapPost("/faults", (FaultBody b) => { Faults.Add(b.Route, b.Mode, b.Times); return Results.Ok(); });
    dev.MapDelete("/faults", () => { Faults.Clear(); return Results.Ok(); });
}

app.Run();

public partial class Program;
