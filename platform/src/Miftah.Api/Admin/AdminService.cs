using System.Collections.Concurrent;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Miftah.Api.Assist;
using Miftah.Api.Data;
using Miftah.Api.Infra;
using Miftah.Api.Journey;
using Miftah.Api.Reading;
using Miftah.Api.Syarah;

namespace Miftah.Api.Admin;

public static class StaffAuth
{
    public const string Scheme = "staff";
    public static readonly Dictionary<string, string> RoleLabel = new() { ["admin"] = "الإدارة", ["ops"] = "التشغيل", ["support"] = "الدعم", ["monitor"] = "المراقبة" };
    /// <summary>الصلاحيات في الخادم؛ الواجهة تخفي الأزرار فقط</summary>
    public static readonly Dictionary<string, string[]> Perms = new()
    {
        ["board.view"] = ["admin", "ops", "support", "monitor"],
        ["cases.view"] = ["admin", "ops", "support"],
        ["cases.act"] = ["admin", "ops", "support"],
        ["controls.change"] = ["admin", "ops"],
        ["outbox.retry"] = ["admin", "ops"],
        ["staff.manage"] = ["admin"],
        ["audit.view"] = ["admin", "ops", "monitor"],
    };
    public static bool Can(string role, string perm) => Perms.TryGetValue(perm, out var r) && r.Contains(role);
}

/// <summary>آخر نتيجة فحص لكل خدمة. «قديم» = لم يصل فحص منذ ضعف الفترة (يختلف عن «متوقف»)</summary>
public class HealthMonitor(IServiceScopeFactory sf, IConfiguration cfg, ILogger<HealthMonitor> log) : BackgroundService
{
    public record Probe(string State, string Detail, DateTimeOffset At, int Ms);
    public readonly ConcurrentDictionary<string, Probe> Last = new();
    public TimeSpan Interval { get; } = TimeSpan.FromSeconds(cfg.GetValue("Health:IntervalSeconds", 30));
    public static readonly Dictionary<string, string> Names = new() { ["database"] = "قاعدة البيانات", ["syarah"] = "سيارة آب", ["storage"] = "تخزين المستندات", ["reading"] = "قراءة المستندات", ["ai_openai"] = "OpenAI", ["ai_claude"] = "Claude", ["sending"] = "الإرسال (SMS/بريد/واتساب)" };

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try { await RunAsync(ct); } catch (Exception e) when (!ct.IsCancellationRequested) { log.LogWarning(e, "health"); }
            await Task.Delay(Interval, ct).ContinueWith(_ => { });
        }
    }
    public async Task RunAsync(CancellationToken ct)
    {
        using var scope = sf.CreateScope();
        var sp = scope.ServiceProvider;
        async Task P(string key, Func<Task<(string, string)>> f)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            (string s, string d) r;
            try { r = await f(); } catch (Exception e) { r = ("down", e.GetType().Name); }
            Last[key] = new Probe(r.s, r.d, DateTimeOffset.UtcNow, (int)sw.ElapsedMilliseconds);
        }
        await P("database", async () => await sp.GetRequiredService<MiftahDb>().Database.CanConnectAsync(ct) ? ("ok", "متصلة") : ("down", "تعذر الاتصال"));
        await P("syarah", async () => await sp.GetRequiredService<ISyarahClient>().PingAsync(ct) ? ("ok", cfg.GetValue("Miftah:TestEnvironment", true) ? "بيئة الاختبار" : "يعمل") : ("down", "لا يستجيب"));
        await P("storage", async () => await sp.GetRequiredService<IDocumentStore>().HealthyAsync(ct) ? ("ok", "مشفّر وخاص") : ("down", "تعذر الكتابة"));
        await P("reading", async () =>
        {
            var on = await sp.GetRequiredService<Controls>().FeatureAsync("reading", ct);
            return !on ? ("paused", "موقوفة من اللوحة") : sp.GetRequiredService<Ocr>().Available ? ("ok", "PDF + قراءة ضوئية") : ("degraded", "PDF النصي فقط");
        });
        var ai = sp.GetRequiredService<AiRouter>();
        foreach (var (k, p) in new[] { ("ai_openai", "openai"), ("ai_claude", "claude") })
            await P(k, () => Task.FromResult(!ai.Configured().Contains(p) ? ("not_configured", "لا يوجد مفتاح") : ai.State(p) == "open" ? ("down", "قاطع الدائرة مفتوح") : ("ok", "يعمل")));
        await P("sending", async () =>
        {
            var db = sp.GetRequiredService<MiftahDb>();
            var stuck = await db.Outbox.CountAsync(m => m.Status == "pending" && m.CreatedAt < DateTimeOffset.UtcNow.AddMinutes(-5), ct);
            var failed = await db.Outbox.CountAsync(m => m.Status == "failed" && m.CreatedAt > DateTimeOffset.UtcNow.AddHours(-24), ct);
            return !await sp.GetRequiredService<Controls>().FeatureAsync("sending", ct) ? ("paused", "موقوف من اللوحة") : stuck > 0 ? ("degraded", $"{stuck} رسالة متأخرة") : failed > 0 ? ("degraded", $"{failed} رسالة فشلت") : ("ok", "يعمل");
        });
    }
}

public class AdminService(MiftahDb db, Controls controls, AuditLog audit, HealthMonitor health, IServiceProvider sp, IConfiguration cfg)
{
    public record Staff(string Id, string Name, string Role);
    public static Staff Current(ClaimsPrincipal p) =>
        p.Identity?.IsAuthenticated == true && p.Identity.AuthenticationType == StaffAuth.Scheme
            ? new Staff(p.FindFirstValue("staff")!, p.FindFirstValue(ClaimTypes.Name)!, p.FindFirstValue(ClaimTypes.Role)!)
            : throw new AppError(401, "unauthenticated", "سجّل دخولك");
    public async Task<Staff> RequireAsync(ClaimsPrincipal p, string perm, CancellationToken ct)
    {
        var s = Current(p);
        var row = await db.Staff.AsNoTracking().FirstOrDefaultAsync(x => x.Id == s.Id, ct);
        // الدور يُقرأ من القاعدة في كل طلب: تغيير الدور أو التعطيل يسري فورًا
        if (row is null || !row.Active) throw new AppError(401, "unauthenticated", "الحساب غير مفعّل");
        if (!StaffAuth.Can(row.Role, perm))
        {
            await audit.WriteAsync(s.Id, row.Role, "access.denied", perm, null, "denied", ct: ct);
            throw new AppError(403, "forbidden", "ليست لديك صلاحية لهذا الإجراء");
        }
        return s with { Role = row.Role };
    }

    public async Task SeedStaffAsync(CancellationToken ct)
    {
        if (await db.Staff.AnyAsync(ct)) return;
        db.Staff.AddRange(
            new StaffUser { Id = "ST-ADMIN", Name = "هند (الإدارة)", Role = "admin", CreatedAt = DateTimeOffset.UtcNow },
            new StaffUser { Id = "ST-OPS", Name = "ماجد (التشغيل)", Role = "ops", CreatedAt = DateTimeOffset.UtcNow },
            new StaffUser { Id = "ST-SUP", Name = "ريما (الدعم)", Role = "support", CreatedAt = DateTimeOffset.UtcNow },
            new StaffUser { Id = "ST-MON", Name = "فهد (المراقبة)", Role = "monitor", CreatedAt = DateTimeOffset.UtcNow });
        // مفاتيح دخول الموظفين في الإنتاج: Admin:StaffKeys = {"ST-ADMIN":"<sha256>"} من مدير الأسرار
        foreach (var kv in cfg.GetSection("Admin:StaffKeys").GetChildren())
            if (db.Staff.Local.FirstOrDefault(s => s.Id == kv.Key) is { } st) st.KeyHash = kv.Value;
        await db.SaveChangesAsync(ct);
    }

    // ---------------- لوحة الطوارئ ----------------
    public async Task<object> BoardAsync(Staff s, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;
        var services = HealthMonitor.Names.Select(kv =>
        {
            var p = health.Last.GetValueOrDefault(kv.Key);
            var stale = p is null || now - p.At > health.Interval * 2;
            return new { key = kv.Key, name = kv.Value, state = stale ? "stale" : p!.State, detail = stale ? "لم يصل فحص حديث — الحالة غير معروفة" : p!.Detail, checkedAt = p?.At, ms = p?.Ms };
        }).ToList();
        var regs = await db.Registrations.AsNoTracking().Include(r => r.Documents).Where(r => r.CreatedAt > now.AddDays(-30)).ToListAsync(ct);
        var views = regs.Select(r => (r, v: RegistrationService.View(r))).ToList();
        var funnel = RegistrationService.StepLabels.Keys.Select(k => new { step = k, label = RegistrationService.StepLabels[k], count = views.Count(x => x.v.Next == k) }).Where(x => x.count > 0);
        var stuckAfter = TimeSpan.FromMinutes(cfg.GetValue("Admin:StuckMinutes", 30));
        var stuck = views.Where(x => x.v.Next != "done" && x.v.Next != "upload" && now - x.r.UpdatedAt > stuckAfter).OrderBy(x => x.r.UpdatedAt).Take(20)
            .Select(x => new { x.r.Id, x.r.Ref, step = x.v.StepLabel, since = x.r.UpdatedAt, error = x.r.LastError, staff = x.r.AssignedStaffId }).ToList();
        var failedSteps = await db.StepRuns.AsNoTracking().Where(x => x.Status == "failed").OrderByDescending(x => x.UpdatedAt).Take(20).ToListAsync(ct);
        var refs = regs.ToDictionary(r => r.Id, r => r.Ref);
        var times = regs.Where(r => r.FirstUploadAt is not null && r.FirstVehicleSavedAt is not null).Select(r => (r.FirstVehicleSavedAt!.Value - r.FirstUploadAt!.Value).TotalSeconds).OrderBy(x => x).ToList();
        double? Pct(double p) => times.Count == 0 ? null : Math.Round(times[(int)Math.Min(times.Count - 1, Math.Floor(p * times.Count))], 1);
        var aiDay = await db.Inquiries.AsNoTracking().Where(i => i.At > now.AddHours(-24)).ToListAsync(ct);
        var features = new Dictionary<string, bool>();
        foreach (var f in Controls.Features) features[f] = await controls.FeatureAsync(f, ct);
        var (m, msg) = await controls.MaintenanceAsync(ct);
        return new
        {
            services, funnel, stuck,
            failedSteps = failedSteps.Select(f => new { registrationId = f.RegistrationId, @ref = refs.GetValueOrDefault(f.RegistrationId), f.Step, f.Error, f.Attempts, f.UpdatedAt }),
            pendingRead = regs.Sum(r => r.Documents.Count(d => d.Status == "pending_read")),
            timing = new { completed = times.Count, p50 = Pct(0.5), p90 = Pct(0.9), targetSeconds = 60, underTarget = times.Count(t => t <= 60) },
            outbox = new { pending = await db.Outbox.CountAsync(x => x.Status == "pending", ct), failed = await db.Outbox.CountAsync(x => x.Status == "failed", ct) },
            inquiries = new { total = aiDay.Count, system = aiDay.Count(i => i.Source == "system"), ai = aiDay.Count(i => i.Source == "ai"), failed = aiDay.Count(i => !i.Ok), byProvider = aiDay.Where(i => i.Provider != null).GroupBy(i => i.Provider).ToDictionary(g => g.Key!, g => g.Count()) },
            security = new { deniedToday = await db.Audit.CountAsync(a => a.Action == "access.denied" && a.At > now.AddHours(-24), ct), failedLogins = await db.Audit.CountAsync(a => a.Action == "staff.login" && a.Result == "failed" && a.At > now.AddHours(-24), ct) },
            controls = new { features, maintenance = m ? msg : null, aiPreferred = await controls.GetAsync("ai.preferred", ct) ?? "openai" },
            me = new { s.Id, s.Name, s.Role, roleLabel = StaffAuth.RoleLabel[s.Role], perms = StaffAuth.Perms.Where(p => p.Value.Contains(s.Role)).Select(p => p.Key) },
        };
    }

    /// <summary>أثر الأمر قبل تنفيذه: كم طلبًا جاريًا يتأثر</summary>
    public async Task<object> ImpactAsync(string action, CancellationToken ct)
    {
        var active = await db.Registrations.AsNoTracking().Include(r => r.Documents).Where(r => r.Status == "active" && r.UpdatedAt > DateTimeOffset.UtcNow.AddDays(-7)).ToListAsync(ct);
        var views = active.Select(RegistrationService.View).ToList();
        return action switch
        {
            "feature.registration" => new { affected = 0, text = "لن تبدأ طلبات جديدة. الطلبات الجارية تكمل كالمعتاد." },
            "feature.uploads" => new { affected = views.Count(v => v.Next is "upload" or "review"), text = "العملاء في خطوة الرفع أو المراجعة لن يقدروا يرفعوا؛ طلباتهم محفوظة." },
            "feature.reading" => new { affected = views.Count(v => v.Next is "upload" or "processing" or "review"), text = "الملفات الجديدة تُحفظ «بانتظار القراءة» ولا يُطلب من العميل إعادة الرفع." },
            "feature.sending" => new { affected = await db.Outbox.CountAsync(x => x.Status == "pending", ct), text = "الرسائل (رموز التحقق والتقارير) تبقى في الصندوق الصادر وتُرسل عند الاستئناف — العملاء لن يستلموا رموز التحقق." },
            "feature.reports" => new { affected = await db.ReportSchedules.CountAsync(x => x.Status == "active", ct), text = "التقارير المجدولة لا تُجهّز حتى الاستئناف." },
            "feature.assist_ai" => new { affected = 0, text = "الأسئلة المعروفة تُجاب من النظام كالمعتاد؛ الأسئلة المفتوحة تحصل ردًا عامًا." },
            "maintenance" => new { affected = views.Count, text = "كل تعديلات العملاء تُرفض برسالة الصيانة؛ الطلبات محفوظة في خطوتها." },
            "ai.preferred" => new { affected = 0, text = "تتحول الأسئلة المفتوحة للمزود المختار، والآخر احتياطي." },
            _ => new { affected = 0, text = "" },
        };
    }
    public async Task<object> CommandAsync(Staff s, string action, string value, string? reason, bool confirm, CancellationToken ct)
    {
        var impact = await ImpactAsync(action, ct);
        if (!confirm) return new { needsConfirm = true, impact };
        if (string.IsNullOrWhiteSpace(reason) || reason.Trim().Length < 5) throw new AppError(422, "reason_required", "اكتب سبب الأمر (5 أحرف على الأقل)");
        var key = action.StartsWith("feature.") ? action : action;
        if (action.StartsWith("feature.") && !Controls.Features.Contains(action[8..])) throw new AppError(422, "unknown_feature", "ميزة غير معروفة");
        if (action == "ai.preferred" && value is not ("openai" or "claude")) throw new AppError(422, "invalid", "المزود: openai أو claude");
        if (action is not ("maintenance" or "ai.preferred") && !action.StartsWith("feature.")) throw new AppError(422, "unknown_action", "أمر غير معروف");
        await controls.SetAsync(key, value, reason.Trim(), s.Id, ct);
        await audit.WriteAsync(s.Id, s.Role, "control." + action, value, reason.Trim(), detail: JsonSerializer.Serialize(impact), ct: ct);
        return new { ok = true, impact };
    }

    // ---------------- الطلبات ----------------
    public async Task<object> RegistrationsAsync(Staff s, string? filter, CancellationToken ct)
    {
        var q = db.Registrations.AsNoTracking().Include(r => r.Documents).OrderByDescending(r => r.UpdatedAt).Take(200);
        var rows = (await q.ToListAsync(ct)).Select(r => (r, v: RegistrationService.View(r)));
        if (s.Role == "support") rows = rows.Where(x => x.r.AssignedStaffId is null || x.r.AssignedStaffId == s.Id);
        if (filter == "stuck") rows = rows.Where(x => x.v.Next != "done" && x.r.UpdatedAt < DateTimeOffset.UtcNow.AddMinutes(-cfg.GetValue("Admin:StuckMinutes", 30)));
        if (filter == "failed") rows = rows.Where(x => x.r.LastError is not null);
        return rows.Select(x => new
        {
            x.r.Id, x.r.Ref, company = x.r.Fields.GetValueOrDefault("companyName")?.Value, step = x.v.StepLabel, next = x.v.Next, x.r.LastError, x.r.UpdatedAt,
            staff = x.r.AssignedStaffId, account = x.r.SyarahAccountId, seconds = (x.v.Timing as dynamic).seconds,
        }).ToList();
    }
    public async Task<object> RegistrationAsync(Staff s, Guid id, CancellationToken ct)
    {
        var r = await db.Registrations.AsNoTracking().Include(x => x.Documents).FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw new AppError(404, "not_found", "غير موجود");
        if (s.Role == "support" && r.AssignedStaffId is not null && r.AssignedStaffId != s.Id) throw new AppError(403, "forbidden", "الطلب مستلم من موظف آخر");
        var v = RegistrationService.View(r);
        var steps = await db.StepRuns.AsNoTracking().Where(x => x.RegistrationId == id).OrderBy(x => x.StartedAt).Select(x => new { x.Step, x.Status, x.Attempts, x.Error, x.UpdatedAt }).ToListAsync(ct);
        // الجوال والبريد مقنّعان للموظف؛ المستندات بياناتها الوصفية فقط
        var fields = v.Fields.Select(f => f with { Value = f.Key == "phone" ? Ids.MaskPhone(f.Value) : f.Key == "email" ? Ids.MaskEmail(f.Value) : f.Value });
        await audit.WriteAsync(s.Id, s.Role, "case.view", r.Ref, null, ct: ct);
        return new { v.Id, v.Ref, v.Next, v.StepLabel, fields, v.Missing, documents = v.Documents, v.Account, v.Vehicle, v.Readiness, v.LastError, v.Timing, steps, staff = r.AssignedStaffId };
    }
    public async Task<object> ActAsync(Staff s, Guid id, string act, string? reason, CancellationToken ct)
    {
        var r = await db.Registrations.Include(x => x.Documents).FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw new AppError(404, "not_found", "غير موجود");
        if (s.Role == "support" && r.AssignedStaffId is not null && r.AssignedStaffId != s.Id) throw new AppError(403, "forbidden", "الطلب مستلم من موظف آخر");
        var reg = sp.GetRequiredService<RegistrationService>();
        string result = "ok";
        switch (act)
        {
            case "claim": r.AssignedStaffId = s.Id; await db.SaveChangesAsync(ct); break;
            case "release": r.AssignedStaffId = null; await db.SaveChangesAsync(ct); break;
            case "retry":
                if (string.IsNullOrWhiteSpace(reason)) throw new AppError(422, "reason_required", "اكتب سبب إعادة المحاولة");
                try { await reg.ContinueAsync(r, ct); } catch (AppError e) { result = "failed: " + e.Message; }
                break;
            case "reread": result = $"reread {await reg.ReprocessPendingAsync(r, ct)}"; break;
            case "remind":
                var phone = r.VerifiedPhone ?? r.Fields.GetValueOrDefault("phone")?.Value ?? throw new AppError(422, "no_phone", "لا يوجد جوال في الطلب");
                var sent = await sp.GetRequiredService<Outbox>().EnqueueAsync($"remind:{r.Id:N}:{DateTimeOffset.UtcNow:yyyyMMdd}", "sms", phone,
                    $"طلبك {r.Ref} في منصة مفتاح عند خطوة «{RegistrationService.View(r).StepLabel}». كمّل من نفس الخطوة: {cfg["Miftah:PublicUrl"]}/#/register", null, ct);
                result = sent ? "sent" : "duplicate_today"; break;
            default: throw new AppError(422, "unknown_action", "إجراء غير معروف");
        }
        await audit.WriteAsync(s.Id, s.Role, "case." + act, r.Ref, reason, result.StartsWith("failed") ? "failed" : "ok", result, ct);
        return new { result, view = RegistrationService.View(r) };
    }

    public async Task<object> OutboxAsync(CancellationToken ct) =>
        (await db.Outbox.AsNoTracking().OrderByDescending(x => x.Id).Take(100).ToListAsync(ct)).Select(m => new
        { m.Id, m.Channel, to = m.Channel == "email" ? Ids.MaskEmail(m.To) : Ids.MaskPhone(m.To), kind = m.DedupeKey.Split(':')[0], m.Status, m.Attempts, m.Error, m.CreatedAt, m.SentAt });
    public async Task<object> RetryOutboxAsync(Staff s, long id, string? reason, CancellationToken ct)
    {
        var m = await db.Outbox.FindAsync([id], ct) ?? throw new AppError(404, "not_found", "غير موجود");
        if (m.Status == "sent") return new { result = "already_sent" }; // لا نرسل مرتين
        m.Status = "pending"; m.Attempts = 0; m.Error = null; await db.SaveChangesAsync(ct);
        await audit.WriteAsync(s.Id, s.Role, "outbox.retry", id.ToString(), reason, ct: ct);
        return new { result = "queued" };
    }
    public async Task<object> StaffAsync(CancellationToken ct) => (await db.Staff.AsNoTracking().OrderBy(x => x.Id).ToListAsync(ct)).Select(x => new { x.Id, x.Name, x.Role, roleLabel = StaffAuth.RoleLabel[x.Role], x.Active });
    public async Task<object> UpdateStaffAsync(Staff s, string id, string? role, bool? active, string? reason, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(reason)) throw new AppError(422, "reason_required", "اكتب السبب");
        var u = await db.Staff.FindAsync([id], ct) ?? throw new AppError(404, "not_found", "غير موجود");
        if (id == s.Id && (role is not null && role != "admin" || active == false)) throw new AppError(422, "self", "لا تقدر تسحب صلاحيتك بنفسك");
        if (role is not null) { if (!StaffAuth.RoleLabel.ContainsKey(role)) throw new AppError(422, "invalid_role", "دور غير معروف"); u.Role = role; }
        if (active is not null) u.Active = active.Value;
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(s.Id, s.Role, "staff.update", id, reason, detail: JsonSerializer.Serialize(new { role, active }), ct: ct);
        return new { u.Id, u.Role, u.Active };
    }
    public async Task<object> AuditAsync(CancellationToken ct) => await db.Audit.AsNoTracking().OrderByDescending(a => a.Id).Take(200).ToListAsync(ct);
}
