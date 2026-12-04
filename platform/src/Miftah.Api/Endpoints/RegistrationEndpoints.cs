using Miftah.Api.Infra;
using Miftah.Api.Journey;

namespace Miftah.Api.Endpoints;

public static class RegistrationEndpoints
{
    public record FieldsBody(Dictionary<string, string?> Values);
    public record HashBody(string Hash);
    public record OtpBody(Guid ChallengeId, string Code);
    public record CodeBody(string Code);
    public record RefBody(string Ref);
    public record FixBody(string Code, string? DriverName, string? DriverPhone);

    public static void MapRegistrationEndpoints(this WebApplication app)
    {
        var g = app.MapGroup("/api/reg");
        async Task<Journey.RegistrationService.RegView> ViewOf(RegistrationService s, Guid id, HttpContext ctx, CancellationToken ct) =>
            RegistrationService.View(await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct));

        g.MapPost("", async (HttpContext ctx, RegistrationService s, CancellationToken ct) =>
            RegistrationService.View(await s.StartAsync(await CustomerSession.EnsureAsync(ctx), ct)));
        g.MapGet("/current", async (HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        {
            var sid = CustomerSession.Sid(ctx);
            var r = sid is null ? null : await s.CurrentAsync(sid, ct);
            return Results.Ok(new { registration = r is null ? null : RegistrationService.View(r) });
        });
        g.MapGet("/{id:guid}", ViewOf);

        g.MapPost("/{id:guid}/documents", async (Guid id, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        {
            var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct);
            if (!ctx.Request.HasFormContentType) throw new AppError(400, "no_file", "أرفق ملفًا");
            var form = await ctx.Request.ReadFormAsync(ct);
            var file = form.Files.FirstOrDefault() ?? throw new AppError(400, "no_file", "أرفق ملفًا");
            if (file.Length > app.Configuration.GetValue("Upload:MaxBytes", 10 * 1024 * 1024)) throw new AppError(413, "too_large", "حجم الملف أكبر من ١٠ ميجابايت");
            using var ms = new MemoryStream(); await file.CopyToAsync(ms, ct);
            await s.UploadAsync(r, file.FileName, ms.ToArray(), ctx.Request.Query["replace"].FirstOrDefault(), ct);
            return RegistrationService.View(r);
        }).DisableAntiforgery().RequireRateLimiting("upload");

        g.MapPatch("/{id:guid}/fields", async (Guid id, FieldsBody b, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); await s.SetFieldsAsync(r, b.Values, ct); return RegistrationService.View(r); });
        g.MapPost("/{id:guid}/review", async (Guid id, HashBody b, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); await s.ConfirmReviewAsync(r, b.Hash, ct); return RegistrationService.View(r); });
        g.MapPost("/{id:guid}/otp", async (Guid id, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); return Results.Ok(new { challengeId = await s.SendPhoneOtpAsync(r, ct), sentTo = Ids.MaskPhone(r.Fields["phone"].Value) }); })
            .RequireRateLimiting("otp");
        g.MapPost("/{id:guid}/otp/verify", async (Guid id, OtpBody b, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); await s.VerifyPhoneAsync(r, b.ChallengeId, b.Code, ct); return RegistrationService.View(r); });

        // فتح الحساب أو اكتشاف حساب قائم
        g.MapPost("/{id:guid}/account", async (Guid id, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        {
            var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct);
            await s.OpenAccountAsync(r, ct);
            if (r.SyarahUserId is not null) await CustomerSession.SignInAsync(ctx, CustomerSession.Sid(ctx)!, "PU-" + r.SyarahUserId);
            return RegistrationService.View(r);
        });
        g.MapPost("/{id:guid}/link", async (Guid id, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); return Results.Ok(new { sentTo = await s.StartLinkAsync(r, ct) }); }).RequireRateLimiting("otp");
        g.MapPost("/{id:guid}/link/confirm", async (Guid id, CodeBody b, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        {
            var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct);
            await s.ConfirmLinkAsync(r, b.Code, ct);
            await CustomerSession.SignInAsync(ctx, CustomerSession.Sid(ctx)!, "PU-" + r.SyarahUserId);
            return RegistrationService.View(r);
        });
        g.MapPost("/{id:guid}/vehicle", async (Guid id, RegistrationService.VehicleInput b, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); await s.SaveFirstVehicleAsync(r, b, ct); return RegistrationService.View(r); });
        g.MapPost("/{id:guid}/readiness", async (Guid id, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); await s.CheckReadinessAsync(r, ct); return RegistrationService.View(r); });
        g.MapPost("/{id:guid}/fix", async (Guid id, FixBody b, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); await s.FixAsync(r, b.Code, b.DriverName, b.DriverPhone, ct); return RegistrationService.View(r); });
        g.MapPost("/{id:guid}/continue", async (Guid id, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
        { var r = await s.OwnedAsync(id, CustomerSession.Sid(ctx) ?? "", ct); await s.ContinueAsync(r, ct); return RegistrationService.View(r); });

        // الاستئناف من جهاز آخر
        g.MapPost("/resume", async (RefBody b, RegistrationService s, CancellationToken ct) =>
        { var (c, m) = await s.ResumeStartAsync(b.Ref, ct); return Results.Ok(new { challengeId = c, sentTo = m }); }).RequireRateLimiting("otp");
        g.MapPost("/resume/confirm", async (OtpBody b, HttpContext ctx, RegistrationService s, CancellationToken ct) =>
            RegistrationService.View(await s.ResumeConfirmAsync(b.ChallengeId, b.Code, await CustomerSession.EnsureAsync(ctx), ct)));
    }
}
