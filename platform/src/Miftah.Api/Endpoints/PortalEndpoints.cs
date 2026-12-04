using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using Miftah.Api.Admin;
using Miftah.Api.Assist;
using Miftah.Api.Data;
using Miftah.Api.Fleet;
using Miftah.Api.Infra;
using Miftah.Api.Journey;
using Miftah.Api.Reports;
using Miftah.Api.Syarah;

namespace Miftah.Api.Endpoints;

public static class SessionEndpoints
{
    public record DemoLogin(string UserId);
    public record PhoneBody(string Phone);
    public record VerifyBody(Guid ChallengeId, string Code);

    public static async Task<PortalUser> UserAsync(HttpContext ctx, MiftahDb db) =>
        CustomerSession.UserId(ctx) is { } uid && await db.PortalUsers.FindAsync(uid) is { } u ? u : throw new AppError(401, "unauthenticated", "سجّل دخولك");

    public static void MapSessionEndpoints(this WebApplication app)
    {
        var testEnv = app.Configuration.GetValue("Miftah:TestEnvironment", true);
        var g = app.MapGroup("/api/session");
        g.MapGet("/me", async (HttpContext ctx, MiftahDb db) =>
        {
            var u = CustomerSession.UserId(ctx) is { } uid ? await db.PortalUsers.FindAsync(uid) : null;
            return Results.Ok(new { user = u is null ? null : new { u.Id, u.Name, u.Role, u.AccountName, accountId = u.SyarahAccountId } });
        });
        // بيئة الاختبار: دخول بمستخدم تجريبي. الإنتاج: الدخول الموحد لسيارة آب (مطلوب من الفريق) أو رمز الجوال
        g.MapGet("/demo-users", async (MiftahDb db) => testEnv ? Results.Ok(await db.PortalUsers.Where(u => u.Id.StartsWith("PU-DEMO")).Select(u => new { u.Id, u.Name, u.Role, u.AccountName }).ToListAsync()) : Results.NotFound());
        g.MapPost("/demo-login", async (DemoLogin b, HttpContext ctx, MiftahDb db) =>
        {
            if (!testEnv) return Results.NotFound();
            var u = await db.PortalUsers.FindAsync(b.UserId) ?? throw new AppError(404, "not_found", "مستخدم غير موجود");
            await CustomerSession.SignInAsync(ctx, await CustomerSession.EnsureAsync(ctx), u.Id);
            return Results.Ok(new { ok = true });
        });
        g.MapPost("/login", async (PhoneBody b, MiftahDb db, OtpService otp, CancellationToken ct) =>
        {
            var phone = Ids.NormalizePhone(b.Phone) ?? throw new AppError(422, "invalid_phone", "رقم جوال سعودي يبدأ بـ05");
            // لا نكشف هل الرقم مسجل: نفس الرد دائمًا
            Guid? ch = await db.PortalUsers.AnyAsync(u => u.Phone == phone, ct) ? await otp.SendAsync("login", phone, null, ct) : Guid.NewGuid();
            return Results.Ok(new { challengeId = ch, sentTo = Ids.MaskPhone(phone) });
        }).RequireRateLimiting("otp");
        g.MapPost("/login/verify", async (VerifyBody b, HttpContext ctx, MiftahDb db, OtpService otp, CancellationToken ct) =>
        {
            var o = await otp.VerifyAsync(b.ChallengeId, "login", b.Code, ct);
            var u = await db.PortalUsers.FirstAsync(x => x.Phone == o.Target, ct);
            await CustomerSession.SignInAsync(ctx, await CustomerSession.EnsureAsync(ctx), u.Id);
            return Results.Ok(new { ok = true });
        });
        g.MapPost("/logout", async (HttpContext ctx) => { await ctx.SignOutAsync(); return Results.Ok(new { ok = true }); });

        // «اسأل مفتاح» للزائر والعميل
        app.MapPost("/api/ask", async (AskBody b, HttpContext ctx, MiftahDb db, InquiryService s, RegistrationService reg, CancellationToken ct) =>
        {
            if (string.IsNullOrWhiteSpace(b.Question) || b.Question.Length > 500) throw new AppError(422, "invalid", "اكتب سؤالك (حتى 500 حرف)");
            var u = CustomerSession.UserId(ctx) is { } uid ? await db.PortalUsers.FindAsync([uid], ct) : null;
            var r = CustomerSession.Sid(ctx) is { } sid ? await reg.CurrentAsync(sid, ct) : null;
            return await s.AskAsync(b.Question, u, r, ct);
        });

        // صندوق الرسائل التجريبي (بيئة الاختبار فقط): يعرض الرسائل المرسلة بدل مزود SMS حقيقي
        if (testEnv) app.MapGet("/api/test/inbox", async (string? to, MiftahDb db) =>
            await db.Outbox.Where(m => to == null || m.To == to).OrderByDescending(m => m.Id).Take(30).Select(m => new { m.Channel, m.To, m.Subject, m.Body, m.Status, m.CreatedAt }).ToListAsync());
    }
    public record AskBody(string Question);
}

public static class PortalEndpoints
{
    public record PolicyBody(string Period, decimal Liters);
    public record DriverBody(string Name, string Phone, string? VehicleId);
    public record RefuelBody(decimal Liters);
    public record StatusBody(string Status);
    public record ReportNowBody(string Frequency);

    public static void MapPortalEndpoints(this WebApplication app)
    {
        var testEnv = app.Configuration.GetValue("Miftah:TestEnvironment", true);
        var g = app.MapGroup("/api/portal");
        g.MapGet("/overview", async (HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => await f.OverviewAsync(await SessionEndpoints.UserAsync(ctx, db), ct));
        g.MapGet("/vehicles", async (HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => await f.VehiclesAsync(await SessionEndpoints.UserAsync(ctx, db), ct));
        g.MapPost("/vehicles", async (FleetService.VehicleBody b, HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) =>
            await f.AddVehicleAsync(await SessionEndpoints.UserAsync(ctx, db), b, ctx.Request.Headers["Idempotency-Key"].FirstOrDefault() ?? Guid.NewGuid().ToString("N"), ct));
        g.MapGet("/vehicles/{id}/eligibility", async (string id, HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => await f.EligibilityAsync(await SessionEndpoints.UserAsync(ctx, db), id, ct));
        g.MapPut("/vehicles/{id}/policy", async (string id, PolicyBody b, HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => await f.SetPolicyAsync(await SessionEndpoints.UserAsync(ctx, db), id, b.Period, b.Liters, ct));
        if (testEnv) g.MapPost("/vehicles/{id}/test-refuel", async (string id, RefuelBody b, HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => await f.TestRefuelAsync(await SessionEndpoints.UserAsync(ctx, db), id, b.Liters, ct));
        g.MapGet("/drivers", async (HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => await f.DriversAsync(await SessionEndpoints.UserAsync(ctx, db), ct));
        g.MapPost("/drivers", async (DriverBody b, HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => await f.AddDriverAsync(await SessionEndpoints.UserAsync(ctx, db), b.Name, b.Phone, b.VehicleId, ct));
        g.MapGet("/transactions", async (int? days, HttpContext ctx, MiftahDb db, ISyarahClient s, CancellationToken ct) =>
        {
            var u = await SessionEndpoints.UserAsync(ctx, db);
            var plates = (await s.ListVehiclesAsync(u.SyarahAccountId, ct)).ToDictionary(v => v.Id, v => v.Plate);
            return (await s.TransactionsAsync(u.SyarahAccountId, DateTimeOffset.UtcNow.AddDays(-(days ?? 7)), DateTimeOffset.UtcNow.AddMinutes(1), ct))
                .Select(t => new { t.Id, plate = plates.GetValueOrDefault(t.VehicleId), fuel = FleetService.FuelLabel.GetValueOrDefault(t.FuelType), t.Liters, t.AmountSar, t.Status, reason = t.DeclineCode is null ? null : InquiryService.DeclineText(t.DeclineCode), t.At });
        });
        // بيئة الاختبار: شحن المحفظة لتجربة شرط الرصيد
        if (testEnv) g.MapPost("/wallet/test-topup", async (HttpContext ctx, MiftahDb db, ISyarahClient s, CancellationToken ct) =>
            new { balanceSar = await s.TestTopUpAsync((await SessionEndpoints.UserAsync(ctx, db)).SyarahAccountId, 1000, ct) });

        // الاستيراد من Excel
        g.MapGet("/import/template", () => Results.File(FleetService.Template(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "miftah-vehicles-template.xlsx"));
        g.MapPost("/import", async (HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) =>
        {
            var u = await SessionEndpoints.UserAsync(ctx, db);
            var form = await ctx.Request.ReadFormAsync(ct);
            var file = form.Files.FirstOrDefault() ?? throw new AppError(400, "no_file", "أرفق ملف Excel");
            if (file.Length > 5 * 1024 * 1024) throw new AppError(413, "too_large", "الملف أكبر من 5 ميجابايت");
            using var ms = new MemoryStream(); await file.CopyToAsync(ms, ct);
            return FleetService.BatchView(await f.PreviewAsync(u, ms.ToArray(), ct));
        }).DisableAntiforgery().RequireRateLimiting("upload");
        g.MapPost("/import/{id:guid}/commit", async (Guid id, HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => FleetService.BatchView(await f.CommitAsync(await SessionEndpoints.UserAsync(ctx, db), id, ct)));
        g.MapGet("/import/{id:guid}", async (Guid id, HttpContext ctx, MiftahDb db, FleetService f, CancellationToken ct) => FleetService.BatchView(await f.BatchAsync(await SessionEndpoints.UserAsync(ctx, db), id, ct)));

        // التقارير
        g.MapGet("/reports", async (HttpContext ctx, MiftahDb db, ReportService r, CancellationToken ct) => await r.ListAsync(await SessionEndpoints.UserAsync(ctx, db), ct));
        g.MapPost("/reports", async (ReportService.ScheduleBody b, HttpContext ctx, MiftahDb db, ReportService r, CancellationToken ct) => { var s = await r.CreateAsync(await SessionEndpoints.UserAsync(ctx, db), b, ct); return Results.Ok(new { s.Id, s.NextRunAt }); });
        g.MapPost("/reports/{id:guid}/status", async (Guid id, StatusBody b, HttpContext ctx, MiftahDb db, ReportService r, CancellationToken ct) => { await r.SetStatusAsync(await SessionEndpoints.UserAsync(ctx, db), id, b.Status, ct); return Results.Ok(new { ok = true }); });
        g.MapPost("/reports/now", async (ReportNowBody b, HttpContext ctx, MiftahDb db, ReportService r, CancellationToken ct) =>
        {
            var u = await SessionEndpoints.UserAsync(ctx, db);
            var to = DateTimeOffset.UtcNow; var from = b.Frequency switch { "daily" => to.AddDays(-1), "monthly" => to.AddMonths(-1), _ => to.AddDays(-7) };
            return await r.BuildAsync(u.SyarahAccountId, from, to, ct);
        });
    }
}

public static class AdminEndpoints
{
    public record LoginBody(string StaffId, string? Key);
    public record CommandBody(string Action, string Value, string? Reason, bool Confirm);
    public record ActBody(string Action, string? Reason);
    public record ReasonBody(string? Reason);
    public record StaffBody(string? Role, bool? Active, string? Reason);

    public static void MapAdminEndpoints(this WebApplication app)
    {
        var testEnv = app.Configuration.GetValue("Miftah:TestEnvironment", true);
        var g = app.MapGroup("/api/admin");
        async Task<ClaimsPrincipal> Staff(HttpContext ctx) { var r = await ctx.AuthenticateAsync(StaffAuth.Scheme); return r.Succeeded ? r.Principal! : new ClaimsPrincipal(); }

        g.MapGet("/demo-staff", async (MiftahDb db) => testEnv ? Results.Ok(await db.Staff.Where(s => s.Active).Select(s => new { s.Id, s.Name, s.Role }).ToListAsync()) : Results.NotFound());
        g.MapPost("/login", async (LoginBody b, HttpContext ctx, MiftahDb db, AuditLog audit, CancellationToken ct) =>
        {
            var s = await db.Staff.FirstOrDefaultAsync(x => x.Id == b.StaffId && x.Active, ct);
            // الإنتاج: مفتاح لكل موظف (بصمته في مدير الأسرار) إلى أن يُربط الدخول الموحد
            var ok = s is not null && (testEnv && s.KeyHash is null || s.KeyHash is not null && b.Key is not null && Ids.Sha256(b.Key) == s.KeyHash);
            if (!ok) { await audit.WriteAsync(b.StaffId, null, "staff.login", null, null, "failed", ct: ct); throw new AppError(401, "invalid_login", "بيانات الدخول غير صحيحة"); }
            var p = new ClaimsPrincipal(new ClaimsIdentity([new Claim("staff", s!.Id), new Claim(ClaimTypes.Name, s.Name), new Claim(ClaimTypes.Role, s.Role)], StaffAuth.Scheme));
            await ctx.SignInAsync(StaffAuth.Scheme, p);
            await audit.WriteAsync(s.Id, s.Role, "staff.login", null, null, ct: ct);
            return Results.Ok(new { s.Id, s.Name, s.Role });
        });
        g.MapPost("/logout", async (HttpContext ctx) => { await ctx.SignOutAsync(StaffAuth.Scheme); return Results.Ok(new { ok = true }); });
        g.MapGet("/board", async (HttpContext ctx, AdminService a, CancellationToken ct) => await a.BoardAsync(await a.RequireAsync(await Staff(ctx), "board.view", ct), ct));
        g.MapPost("/health/check", async (HttpContext ctx, AdminService a, HealthMonitor h, CancellationToken ct) => { await a.RequireAsync(await Staff(ctx), "board.view", ct); await h.RunAsync(ct); return Results.Ok(new { ok = true }); });
        g.MapPost("/command", async (CommandBody b, HttpContext ctx, AdminService a, CancellationToken ct) => await a.CommandAsync(await a.RequireAsync(await Staff(ctx), "controls.change", ct), b.Action, b.Value, b.Reason, b.Confirm, ct));
        g.MapGet("/registrations", async (string? filter, HttpContext ctx, AdminService a, CancellationToken ct) => await a.RegistrationsAsync(await a.RequireAsync(await Staff(ctx), "cases.view", ct), filter, ct));
        g.MapGet("/registrations/{id:guid}", async (Guid id, HttpContext ctx, AdminService a, CancellationToken ct) => await a.RegistrationAsync(await a.RequireAsync(await Staff(ctx), "cases.view", ct), id, ct));
        g.MapPost("/registrations/{id:guid}/act", async (Guid id, ActBody b, HttpContext ctx, AdminService a, CancellationToken ct) => await a.ActAsync(await a.RequireAsync(await Staff(ctx), "cases.act", ct), id, b.Action, b.Reason, ct));
        g.MapGet("/outbox", async (HttpContext ctx, AdminService a, CancellationToken ct) => { await a.RequireAsync(await Staff(ctx), "board.view", ct); return await a.OutboxAsync(ct); });
        g.MapPost("/outbox/{id:long}/retry", async (long id, ReasonBody b, HttpContext ctx, AdminService a, CancellationToken ct) => await a.RetryOutboxAsync(await a.RequireAsync(await Staff(ctx), "outbox.retry", ct), id, b.Reason, ct));
        g.MapGet("/staff", async (HttpContext ctx, AdminService a, CancellationToken ct) => { await a.RequireAsync(await Staff(ctx), "staff.manage", ct); return await a.StaffAsync(ct); });
        g.MapPatch("/staff/{id}", async (string id, StaffBody b, HttpContext ctx, AdminService a, CancellationToken ct) => await a.UpdateStaffAsync(await a.RequireAsync(await Staff(ctx), "staff.manage", ct), id, b.Role, b.Active, b.Reason, ct));
        g.MapGet("/audit", async (HttpContext ctx, AdminService a, CancellationToken ct) => { await a.RequireAsync(await Staff(ctx), "audit.view", ct); return await a.AuditAsync(ct); });
    }
}
