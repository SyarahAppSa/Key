using Microsoft.EntityFrameworkCore;
using Miftah.Api.Assist;
using Miftah.Api.Data;
using Miftah.Api.Infra;
using Miftah.Api.Syarah;

namespace Miftah.Api.Reports;

/// <summary>تقارير الوقود المجدولة: يومي/أسبوعي/شهري بالبريد أو الواتساب. التسليم عبر الصندوق الصادر بمفتاح لكل فترة، فلا يتكرر</summary>
public class ReportService(MiftahDb db, ISyarahClient syarah, Outbox outbox, Controls controls, AuditLog audit)
{
    static readonly TimeSpan Riyadh = TimeSpan.FromHours(3);
    public static readonly Dictionary<string, string> FreqLabel = new() { ["daily"] = "يومي", ["weekly"] = "أسبوعي", ["monthly"] = "شهري" };

    public static DateTimeOffset NextRun(string freq, int hour, DateTimeOffset after)
    {
        var local = after.ToOffset(Riyadh);
        var t = new DateTimeOffset(local.Year, local.Month, local.Day, hour, 0, 0, Riyadh);
        if (freq == "daily") { if (t <= local) t = t.AddDays(1); }
        else if (freq == "weekly") { t = t.AddDays(((int)DayOfWeek.Sunday - (int)local.DayOfWeek + 7) % 7); if (t <= local) t = t.AddDays(7); }
        else { t = new DateTimeOffset(local.Year, local.Month, 1, hour, 0, 0, Riyadh); if (t <= local) t = t.AddMonths(1); }
        return t.ToUniversalTime();
    }
    static (DateTimeOffset From, DateTimeOffset To) PeriodFor(string freq, DateTimeOffset runAt) => freq switch
    {
        "daily" => (runAt.AddDays(-1), runAt), "weekly" => (runAt.AddDays(-7), runAt), _ => (runAt.AddMonths(-1), runAt),
    };

    public record ScheduleBody(string Frequency, int Hour, string Channel, string Target);
    public async Task<ReportSchedule> CreateAsync(PortalUser u, ScheduleBody b, CancellationToken ct)
    {
        Fleet.FleetService.RequireWrite(u);
        if (!FreqLabel.ContainsKey(b.Frequency)) throw new AppError(422, "invalid_frequency", "اختر يومي أو أسبوعي أو شهري");
        if (b.Hour is < 0 or > 23) throw new AppError(422, "invalid_hour", "الساعة بين ٠ و٢٣");
        var target = b.Channel switch
        {
            "email" => System.Text.RegularExpressions.Regex.IsMatch(b.Target ?? "", @"^[^@\s]+@[^@\s]+\.[^@\s]+$") ? b.Target!.ToLowerInvariant() : throw new AppError(422, "invalid_email", "البريد غير صحيح"),
            "whatsapp" => Ids.NormalizePhone(b.Target) ?? throw new AppError(422, "invalid_phone", "رقم الواتساب غير صحيح"),
            _ => throw new AppError(422, "invalid_channel", "اختر البريد أو الواتساب"),
        };
        var s = new ReportSchedule { Id = Guid.NewGuid(), AccountId = u.SyarahAccountId, CreatedBy = u.Id, Frequency = b.Frequency, Hour = b.Hour, Channel = b.Channel, Target = target, NextRunAt = NextRun(b.Frequency, b.Hour, DateTimeOffset.UtcNow), CreatedAt = DateTimeOffset.UtcNow };
        db.ReportSchedules.Add(s); await db.SaveChangesAsync(ct);
        await audit.WriteAsync(u.Id, u.Role, "report.schedule", s.Id.ToString(), null, ct: ct);
        return s;
    }
    public async Task<List<object>> ListAsync(PortalUser u, CancellationToken ct) =>
        (await db.ReportSchedules.Where(s => s.AccountId == u.SyarahAccountId).OrderBy(s => s.CreatedAt).ToListAsync(ct))
        .Select(s => (object)new { s.Id, s.Frequency, freq = FreqLabel[s.Frequency], s.Hour, s.Channel, target = s.Channel == "email" ? Ids.MaskEmail(s.Target) : Ids.MaskPhone(s.Target), s.Status, s.NextRunAt, s.LastRunAt }).ToList();
    public async Task SetStatusAsync(PortalUser u, Guid id, string status, CancellationToken ct)
    {
        Fleet.FleetService.RequireWrite(u);
        var s = await db.ReportSchedules.FirstOrDefaultAsync(x => x.Id == id && x.AccountId == u.SyarahAccountId, ct) ?? throw new AppError(404, "not_found", "الجدول غير موجود");
        if (status == "deleted") db.ReportSchedules.Remove(s);
        else { s.Status = status == "paused" ? "paused" : "active"; if (s.Status == "active") s.NextRunAt = NextRun(s.Frequency, s.Hour, DateTimeOffset.UtcNow); }
        await db.SaveChangesAsync(ct);
    }

    public async Task<object> BuildAsync(string accountId, DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        var tx = await syarah.TransactionsAsync(accountId, from, to, ct);
        var vehicles = (await syarah.ListVehiclesAsync(accountId, ct)).ToDictionary(v => v.Id, v => v.Plate);
        var ok = tx.Where(t => t.Status == "approved").ToList();
        return new
        {
            from, to, liters = ok.Sum(t => t.Liters), sar = ok.Sum(t => t.AmountSar), count = ok.Count, declined = tx.Count(t => t.Status == "declined"),
            byFuel = ok.GroupBy(t => t.FuelType).Select(g => new { fuel = Fleet.FleetService.FuelLabel.GetValueOrDefault(g.Key, g.Key), liters = g.Sum(t => t.Liters), sar = g.Sum(t => t.AmountSar) }),
            topVehicles = ok.GroupBy(t => t.VehicleId).Select(g => new { plate = vehicles.GetValueOrDefault(g.Key, g.Key), liters = g.Sum(t => t.Liters), sar = g.Sum(t => t.AmountSar) }).OrderByDescending(x => x.sar).Take(5),
            declines = tx.Where(t => t.Status == "declined").GroupBy(t => t.DeclineCode).Select(g => new { reason = InquiryService.DeclineText(g.Key), count = g.Count() }),
        };
    }
    static string Text(dynamic r, string label) =>
        $"تقرير الوقود {label} من مفتاح — سيارة آب\nاللترات: {r.liters:0.##}\nالمبلغ: {r.sar:0.##} ريال\nعمليات التعبئة: {r.count}\nالعمليات المرفوضة: {r.declined}";

    /// <summary>تشغيل جدول لفترة محددة: مفتاح التسليم (الجدول + بداية الفترة) يمنع التكرار عند إعادة التشغيل أو تعدد النسخ</summary>
    public async Task<bool> RunAsync(ReportSchedule s, DateTimeOffset runAt, CancellationToken ct)
    {
        var (from, to) = PeriodFor(s.Frequency, runAt);
        var r = await BuildAsync(s.AccountId, from, to, ct);
        var key = $"report:{s.Id:N}:{from:yyyyMMddHH}";
        return await outbox.EnqueueAsync(key, s.Channel, s.Target, Text(r, FreqLabel[s.Frequency]), $"تقرير الوقود {FreqLabel[s.Frequency]}", ct);
    }
    public async Task<int> ProcessDueAsync(DateTimeOffset now, CancellationToken ct)
    {
        if (!await controls.FeatureAsync("reports", ct)) return 0;
        var due = await db.ReportSchedules.Where(s => s.Status == "active" && s.NextRunAt <= now).OrderBy(s => s.NextRunAt).Take(20).ToListAsync(ct);
        foreach (var s in due)
        {
            try { await RunAsync(s, s.NextRunAt, ct); s.LastRunAt = now; s.NextRunAt = NextRun(s.Frequency, s.Hour, s.NextRunAt.AddMinutes(1)); }
            catch (SyarahUnavailableException) { /* يبقى مستحقًا ويُعاد في الدورة التالية */ }
        }
        await db.SaveChangesAsync(ct);
        return due.Count;
    }
}

public class ReportScheduler(IServiceScopeFactory sf, ILogger<ReportScheduler> log, IConfiguration cfg) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        var every = TimeSpan.FromSeconds(cfg.GetValue("Reports:IntervalSeconds", 30));
        while (!ct.IsCancellationRequested)
        {
            try { using var scope = sf.CreateScope(); await scope.ServiceProvider.GetRequiredService<ReportService>().ProcessDueAsync(DateTimeOffset.UtcNow, ct); }
            catch (Exception e) when (!ct.IsCancellationRequested) { log.LogWarning(e, "report scheduler"); }
            await Task.Delay(every, ct).ContinueWith(_ => { });
        }
    }
}
