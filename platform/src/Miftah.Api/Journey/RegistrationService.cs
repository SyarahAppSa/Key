using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Miftah.Api.Data;
using Miftah.Api.Infra;
using Miftah.Api.Reading;
using Miftah.Api.Syarah;

namespace Miftah.Api.Journey;

/// <summary>
/// رحلة التسجيل: المستندات ← قراءة ← سؤال العميل عن الناقص فقط ← مراجعة ← تحقق الجوال ← حساب سيارة آب (إنشاء أو تحقق وربط)
/// ← أول مركبة بحدها (وسائق إن لزم) ← فحص الجاهزية. كل خطوة في سيارة آب لها مفتاح منع تكرار ثابت، فالاستئناف يبدأ
/// من آخر خطوة لم تنجح ولا يكرر الحساب أو المركبة.
/// </summary>
public class RegistrationService(MiftahDb db, IDocumentStore store, DocumentReader reader, ISyarahClient syarah, OtpService otp, Controls controls, IConfiguration cfg, ILogger<RegistrationService> log)
{
    public static readonly Dictionary<string, string> Labels = new()
    {
        ["companyName"] = "اسم المنشأة", ["crNumber"] = "رقم السجل التجاري", ["vatNumber"] = "الرقم الضريبي", ["addrShortCode"] = "العنوان المختصر",
        ["addrBuildingNo"] = "رقم المبنى", ["addrStreet"] = "الشارع", ["addrDistrict"] = "الحي", ["addrCity"] = "المدينة", ["addrPostalCode"] = "الرمز البريدي",
        ["addrAdditionalNo"] = "الرقم الإضافي", ["phone"] = "جوال المفوّض", ["email"] = "البريد الإلكتروني", ["repName"] = "اسم المفوّض",
    };
    static readonly string[] Required = ["companyName", "crNumber", "vatNumber", "addrShortCode", "addrCity", "phone", "email", "repName"];
    static readonly string[] Allowed = ["application/pdf", "image/jpeg", "image/png"];
    public static readonly Dictionary<string, string> DocLabel = new() { ["cr"] = "السجل التجاري", ["vat"] = "شهادة الضريبة", ["address"] = "العنوان الوطني", ["authorization"] = "خطاب تفويض", ["unknown"] = "مستند" };

    // ---------------- الإنشاء والاستئناف ----------------
    public async Task<Registration> StartAsync(string sessionId, CancellationToken ct)
    {
        var cur = await CurrentAsync(sessionId, ct);
        if (cur is not null) return cur;
        if (!await controls.FeatureAsync("registration", ct)) throw new AppError(503, "feature_paused", "التسجيل الجديد متوقف مؤقتًا. جرّب بعد قليل.");
        var r = new Registration { Id = Guid.NewGuid(), Ref = Ids.Short("MF-"), SessionId = sessionId, CreatedAt = DateTimeOffset.UtcNow, UpdatedAt = DateTimeOffset.UtcNow };
        db.Registrations.Add(r); await db.SaveChangesAsync(ct);
        return r;
    }
    public Task<Registration?> CurrentAsync(string sessionId, CancellationToken ct) =>
        db.Registrations.Include(r => r.Documents).Where(r => r.SessionId == sessionId).OrderByDescending(r => r.UpdatedAt).FirstOrDefaultAsync(ct);
    public async Task<Registration> OwnedAsync(Guid id, string sessionId, CancellationToken ct) =>
        await db.Registrations.Include(r => r.Documents).FirstOrDefaultAsync(r => r.Id == id && r.SessionId == sessionId, ct) ?? throw new AppError(404, "not_found", "الطلب غير موجود");
    public Task<Registration?> LoadAsync(Guid id, CancellationToken ct) => db.Registrations.Include(r => r.Documents).FirstOrDefaultAsync(r => r.Id == id, ct);

    /// <summary>الاستئناف من جهاز آخر: رقم الطلب + رمز على الجوال الموثّق في الطلب</summary>
    public async Task<(Guid challenge, string masked)> ResumeStartAsync(string reference, CancellationToken ct)
    {
        var r = await db.Registrations.FirstOrDefaultAsync(x => x.Ref == reference.Trim().ToUpperInvariant(), ct);
        var phone = r?.VerifiedPhone ?? r?.Fields.GetValueOrDefault("phone")?.Value;
        if (r is null || phone is null) throw new AppError(404, "not_found", "ما لقينا طلبًا بهذا الرقم فيه جوال موثّق. ابدأ طلبًا جديدًا.");
        return (await otp.SendAsync("resume", phone, r.Id, ct), Ids.MaskPhone(phone));
    }
    public async Task<Registration> ResumeConfirmAsync(Guid challenge, string code, string sessionId, CancellationToken ct)
    {
        var o = await otp.VerifyAsync(challenge, "resume", code, ct);
        var r = await LoadAsync(o.RegistrationId!.Value, ct) ?? throw new AppError(404, "not_found", "الطلب غير موجود");
        r.SessionId = sessionId; r.UpdatedAt = DateTimeOffset.UtcNow; await db.SaveChangesAsync(ct);
        return r;
    }

    // ---------------- المستندات ----------------
    public async Task<RegDocument> UploadAsync(Registration r, string fileName, byte[] data, string? replaceId, CancellationToken ct)
    {
        if (!await controls.FeatureAsync("uploads", ct)) throw new AppError(503, "feature_paused", "رفع المستندات متوقف مؤقتًا. طلبك محفوظ، وارجع ارفع من نفس الخطوة.");
        if (data.Length == 0) throw new AppError(400, "empty", "الملف فارغ");
        if (data.Length > cfg.GetValue("Upload:MaxBytes", 10 * 1024 * 1024)) throw new AppError(413, "too_large", "حجم الملف أكبر من ١٠ ميجابايت");
        var mime = Sniff(data) ?? throw new AppError(415, "unsupported", "نقبل PDF أو JPG أو PNG فقط");
        if (r.Documents.Count(d => !d.Replaced) >= cfg.GetValue("Upload:MaxFiles", 8)) throw new AppError(422, "too_many", "وصلت للحد الأعلى من الملفات");
        var sha = Ids.Sha256(data);
        if (r.Documents.FirstOrDefault(d => d.Sha256 == sha && !d.Replaced) is { } dup) return dup;
        var doc = new RegDocument { Id = Guid.NewGuid(), RegistrationId = r.Id, FileName = Path.GetFileName(fileName), Mime = mime, Size = data.Length, Sha256 = sha, StorageKey = await store.PutAsync(data, ct), CreatedAt = DateTimeOffset.UtcNow };
        if (replaceId is not null && r.Documents.FirstOrDefault(d => d.Id.ToString() == replaceId) is { } old) old.Replaced = true;
        db.Documents.Add(doc);
        r.FirstUploadAt ??= DateTimeOffset.UtcNow;
        r.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        if (!r.Documents.Contains(doc)) r.Documents.Add(doc); // تتبّع EF يضيفه تلقائيًا؛ لا نكرره في العرض
        await ReadDocAsync(r, doc, data, ct);
        return doc;
    }
    static string? Sniff(byte[] b) =>
        b.Length > 4 && b[0] == 0x25 && b[1] == 0x50 && b[2] == 0x44 && b[3] == 0x46 ? "application/pdf" :
        b.Length > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF ? "image/jpeg" :
        b.Length > 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47 ? "image/png" : null;

    /// <summary>القراءة: إن كانت موقوفة من لوحة الطوارئ يبقى الملف محفوظًا «بانتظار القراءة» ولا يُطلب من العميل إعادة الرفع</summary>
    async Task ReadDocAsync(Registration r, RegDocument doc, byte[]? data, CancellationToken ct)
    {
        if (!await controls.FeatureAsync("reading", ct)) { doc.Status = "pending_read"; await db.SaveChangesAsync(ct); return; }
        var sw = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            data ??= await store.GetAsync(doc.StorageKey, ct);
            var res = await reader.ReadAsync(data, doc.Mime, ct);
            doc.Kind = res.Kind; doc.Status = res.Status; doc.Pages = res.Pages; doc.Error = res.Error; doc.Method = res.Method; doc.Flags = res.Flags;
            doc.ExtractionJson = JsonSerializer.Serialize(res.Fields);
            if (res.Managers.Count > 0) r.Managers = r.Managers.Union(res.Managers).ToList();
        }
        catch (Exception e)
        {
            log.LogWarning(e, "document read failed {Doc}", doc.Id);
            doc.Status = "pending_read"; doc.Error = "تعذرت القراءة الآن، الملف محفوظ وسنقرأه تلقائيًا";
        }
        doc.ReadMs = (int)sw.ElapsedMilliseconds;
        Merge(r);
        r.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
    }
    /// <summary>بعد التعافي: إعادة قراءة الملفات المحفوظة فقط</summary>
    public async Task<int> ReprocessPendingAsync(Registration r, CancellationToken ct)
    {
        var n = 0;
        foreach (var d in r.Documents.Where(d => d.Status == "pending_read" && !d.Replaced).ToList()) { await ReadDocAsync(r, d, null, ct); n++; }
        return n;
    }

    /// <summary>دمج الحقول المقروءة: قيمة العميل تتقدم، وتعارض المستندات يُعرض ليختار العميل</summary>
    void Merge(Registration r)
    {
        var fromDocs = new Dictionary<string, List<(Extracted F, RegDocument D)>>();
        foreach (var d in r.Documents.Where(d => !d.Replaced && d.ExtractionJson is not null).OrderBy(d => d.CreatedAt))
            foreach (var f in JsonSerializer.Deserialize<List<Extracted>>(d.ExtractionJson!) ?? [])
                if (FieldRules.Keys.Contains(f.Key)) (fromDocs.TryGetValue(f.Key, out var l) ? l : fromDocs[f.Key] = []).Add((f, d));
        var fields = new Dictionary<string, FieldValue>(r.Fields);
        foreach (var (key, list) in fromDocs)
        {
            if (fields.TryGetValue(key, out var cur) && cur.Source == "customer") continue;
            // اسم المنشأة: السجل التجاري هو المرجع؛ الأرقام: أي اختلاف = تعارض
            var authoritative = list.Where(x => !x.F.Guessed).ToList();
            var pick = key == "companyName" ? list.FirstOrDefault(x => x.D.Kind == "cr") : default;
            var src = pick.F is not null ? pick : (authoritative.Count > 0 ? authoritative[0] : list[0]);
            var distinct = list.Select(x => Norm(key, x.F.Value)).Distinct().ToList();
            fields[key] = new FieldValue
            {
                Value = src.F.Value, Source = "document", DocName = src.D.FileName, Page = src.F.Page, Guessed = src.F.Guessed,
                Conflicts = key != "companyName" && distinct.Count > 1 ? list.Select(x => new Candidate(x.F.Value, x.D.FileName, x.F.Page)).DistinctBy(c => Norm(key, c.Value)).ToList() : null,
            };
        }
        if (!fields.ContainsKey("repName") && r.Managers.Count == 1) fields["repName"] = new FieldValue { Value = r.Managers[0], Source = "document", DocName = r.Documents.FirstOrDefault(d => d.Kind == "cr")?.FileName, Guessed = true };
        r.Fields = fields;
    }
    static string Norm(string key, string v) => key is "companyName" or "addrStreet" or "addrDistrict" or "addrCity" ? Arabic.Fold(v) : Arabic.LatinDigits(v).Replace(" ", "").ToUpperInvariant();

    // ---------------- المراجعة ----------------
    public async Task SetFieldsAsync(Registration r, Dictionary<string, string?> values, CancellationToken ct)
    {
        if (r.SyarahAccountId is not null) throw new AppError(409, "locked", "فُتح الحساب، والتعديل الآن من بوابة سيارة آب");
        var fields = new Dictionary<string, FieldValue>(r.Fields);
        foreach (var (k, raw) in values)
        {
            if (!Labels.ContainsKey(k)) continue;
            var v = Arabic.Clean(raw ?? "");
            if (v.Length == 0) { fields.Remove(k); continue; }
            var err = Validate(k, ref v);
            if (err is not null) throw new AppError(422, "invalid_field", err, new { field = k });
            if (k == "phone" && r.VerifiedPhone is not null && r.VerifiedPhone != v) { r.PhoneVerifiedAt = null; r.VerifiedPhone = null; }
            fields[k] = new FieldValue { Value = v, Source = "customer" };
        }
        r.Fields = fields; r.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
    }
    static string? Validate(string k, ref string v)
    {
        var d = Arabic.LatinDigits(v).Replace(" ", "");
        switch (k)
        {
            case "crNumber": if (!System.Text.RegularExpressions.Regex.IsMatch(d, @"^[1-7]\d{9}$")) return "رقم السجل ١٠ أرقام"; v = d; break;
            case "vatNumber": if (!System.Text.RegularExpressions.Regex.IsMatch(d, @"^3\d{13}3$")) return "الرقم الضريبي ١٥ رقمًا يبدأ وينتهي بـ٣"; v = d; break;
            case "addrShortCode": d = d.ToUpperInvariant(); if (!System.Text.RegularExpressions.Regex.IsMatch(d, @"^[A-Z]{4}\d{4}$")) return "العنوان المختصر ٤ أحرف و٤ أرقام مثل RAKA2929"; v = d; break;
            case "addrPostalCode": if (!System.Text.RegularExpressions.Regex.IsMatch(d, @"^\d{5}$")) return "الرمز البريدي ٥ أرقام"; v = d; break;
            case "phone": v = Ids.NormalizePhone(v) ?? ""; if (v == "") return "رقم جوال سعودي يبدأ بـ05"; break;
            case "email": if (!System.Text.RegularExpressions.Regex.IsMatch(v, @"^[^@\s]+@[^@\s]+\.[^@\s]+$")) return "البريد غير صحيح"; v = v.ToLowerInvariant(); break;
        }
        return null;
    }
    public static string ReviewHash(Registration r) => Ids.Sha256(JsonSerializer.Serialize(Required.Concat(["addrBuildingNo", "addrStreet", "addrDistrict", "addrPostalCode"]).Select(k => r.Fields.GetValueOrDefault(k)?.Value ?? "")));
    public async Task ConfirmReviewAsync(Registration r, string hash, CancellationToken ct)
    {
        var v = View(r);
        if (v.Missing.Count > 0) throw new AppError(422, "incomplete", "باقي بيانات ناقصة", new { missing = v.Missing });
        if (hash != ReviewHash(r)) throw new AppError(409, "stale", "تغيرت البيانات، راجعها مرة أخرى");
        r.ReviewHash = hash; r.ReviewedAt = DateTimeOffset.UtcNow; r.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
    }

    // ---------------- تحقق الجوال ----------------
    public async Task<Guid> SendPhoneOtpAsync(Registration r, CancellationToken ct)
    {
        var phone = r.Fields.GetValueOrDefault("phone")?.Value ?? throw new AppError(422, "no_phone", "أدخل رقم الجوال");
        return await otp.SendAsync("phone", phone, r.Id, ct);
    }
    public async Task VerifyPhoneAsync(Registration r, Guid challenge, string code, CancellationToken ct)
    {
        var o = await otp.VerifyAsync(challenge, "phone", code, ct);
        if (o.RegistrationId != r.Id) throw new AppError(404, "otp_not_found", "اطلب رمزًا جديدًا");
        r.VerifiedPhone = o.Target; r.PhoneVerifiedAt = DateTimeOffset.UtcNow; r.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
    }

    // ---------------- خطوات سيارة آب (متساوية الأثر) ----------------
    async Task<T> StepAsync<T>(Registration r, string step, Func<string, Task<T>> run, CancellationToken ct)
    {
        var s = await db.StepRuns.FirstOrDefaultAsync(x => x.RegistrationId == r.Id && x.Step == step, ct);
        if (s is { Status: "succeeded", ResultJson: not null }) return JsonSerializer.Deserialize<T>(s.ResultJson)!;
        if (s is null) { db.StepRuns.Add(s = new StepRun { RegistrationId = r.Id, Step = step, IdempotencyKey = $"miftah:{r.Id:N}:{step}", StartedAt = DateTimeOffset.UtcNow }); }
        s.Attempts++; s.Status = "started"; s.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        try
        {
            var result = await run(s.IdempotencyKey);
            s.Status = "succeeded"; s.Error = null; s.ResultJson = JsonSerializer.Serialize(result); s.UpdatedAt = DateTimeOffset.UtcNow;
            r.LastError = null;
            await db.SaveChangesAsync(ct);
            return result;
        }
        catch (Exception e) when (e is SyarahUnavailableException or SyarahRuleException)
        {
            s.Status = "failed"; s.Error = e is SyarahRuleException re ? $"{re.Code}: {re.Message}" : e.Message; s.UpdatedAt = DateTimeOffset.UtcNow;
            r.LastError = s.Error; r.UpdatedAt = DateTimeOffset.UtcNow;
            await db.SaveChangesAsync(CancellationToken.None);
            if (e is SyarahUnavailableException) throw new AppError(503, "syarah_unavailable", "تعذر الوصول لسيارة آب الآن. طلبك محفوظ عند هذه الخطوة، اضغط «كمّل» ونكمل من نفس النقطة بدون تكرار.");
            throw;
        }
    }

    /// <summary>فتح الحساب: نبحث بالسجل أولًا؛ إن وُجد حساب قائم نسلك مسار «التحقق والربط» بدل إنشاء حساب مكرر</summary>
    public async Task OpenAccountAsync(Registration r, CancellationToken ct)
    {
        var v = View(r);
        if (v.Next is not ("create_account" or "link_account")) throw new AppError(409, "not_ready", "الطلب غير جاهز لفتح الحساب", new { next = v.Next });
        if (r.SyarahAccountId is not null) return;
        var cr = r.Fields["crNumber"].Value!;
        var started = await db.StepRuns.AnyAsync(x => x.RegistrationId == r.Id && x.Step == "create_account", ct);
        if (!started)
        {
            var lk = await StepAsync(r, "lookup_account", _ => syarah.LookupAccountAsync(cr, ct), ct);
            if (lk.Exists)
            {
                r.ExistingAccountId = lk.AccountId; r.ExistingMaskedPhone = lk.MaskedPhone; r.UpdatedAt = DateTimeOffset.UtcNow;
                await db.SaveChangesAsync(ct);
                return;
            }
        }
        string F(string k) => r.Fields.GetValueOrDefault(k)?.Value ?? "";
        var created = await StepAsync(r, "create_account", key => syarah.CreateAccountAsync(new NewAccount(cr, F("companyName"), F("vatNumber"), r.VerifiedPhone!, F("email"), F("addrCity"), F("addrShortCode"), F("repName")), key, ct), ct);
        r.SyarahAccountId = created.AccountId; r.SyarahUserId = created.UserId; r.AccountStatus = created.Status; r.AccountMode = "created";
        r.RequireDriver = created.RequireDriver; r.RequireNfc = created.RequireNfc; r.UpdatedAt = DateTimeOffset.UtcNow;
        await EnsurePortalUserAsync(r, ct);
        await db.SaveChangesAsync(ct);
    }
    public async Task<string> StartLinkAsync(Registration r, CancellationToken ct)
    {
        if (r.ExistingAccountId is null) throw new AppError(409, "no_existing", "لا يوجد حساب قائم لهذا السجل");
        var lr = await syarah.StartLinkAsync(r.ExistingAccountId, ct);
        r.LinkRequestId = lr.RequestId; r.UpdatedAt = DateTimeOffset.UtcNow; await db.SaveChangesAsync(ct);
        return lr.SentTo;
    }
    public async Task ConfirmLinkAsync(Registration r, string code, CancellationToken ct)
    {
        if (r.LinkRequestId is null) throw new AppError(409, "no_link", "اطلب رمز الربط أولًا");
        LinkConfirmed res;
        try { res = await syarah.ConfirmLinkAsync(r.LinkRequestId, code, ct); }
        catch (SyarahRuleException e) { throw new AppError(422, "link_failed", e.Message); }
        var acc = await syarah.GetAccountAsync(res.AccountId, ct);
        r.SyarahAccountId = res.AccountId; r.SyarahUserId = res.UserId; r.AccountMode = "linked"; r.AccountStatus = acc.Status;
        r.RequireDriver = acc.FleetPolicy.RequireDriver; r.RequireNfc = acc.FleetPolicy.RequireNfc; r.UpdatedAt = DateTimeOffset.UtcNow;
        await EnsurePortalUserAsync(r, ct, acc.Name);
        await db.SaveChangesAsync(ct);
    }
    async Task EnsurePortalUserAsync(Registration r, CancellationToken ct, string? accountName = null)
    {
        var id = "PU-" + r.SyarahUserId;
        if (await db.PortalUsers.FindAsync([id], ct) is null)
            db.PortalUsers.Add(new PortalUser { Id = id, SyarahAccountId = r.SyarahAccountId!, SyarahUserId = r.SyarahUserId, Name = r.Fields.GetValueOrDefault("repName")?.Value ?? "", Phone = r.VerifiedPhone ?? "", AccountName = accountName ?? r.Fields["companyName"].Value!, Role = "owner", CreatedAt = DateTimeOffset.UtcNow });
    }

    public record VehicleInput(string Plate, string FuelType, string Period, decimal Liters, string? DriverName, string? DriverPhone);

    /// <summary>أول مركبة: الإنشاء ← الحد ← شريحة NFC إن لزمت ← السائق إن لزم أو أُدخل ← فحص الجاهزية</summary>
    public async Task SaveFirstVehicleAsync(Registration r, VehicleInput input, CancellationToken ct)
    {
        if (r.SyarahAccountId is null) throw new AppError(409, "no_account", "افتح الحساب أولًا");
        if (r.AccountStatus == "pending_review") throw new AppError(409, "pending_review", "الحساب قيد مراجعة سيارة آب؛ نكمل المركبة بعد التفعيل");
        if (!new[] { "gasoline91", "gasoline95", "diesel" }.Contains(input.FuelType)) throw new AppError(422, "invalid_fuel", "اختر نوع الوقود");
        if (!new[] { "daily", "weekly", "monthly" }.Contains(input.Period)) throw new AppError(422, "invalid_period", "اختر الحد: يومي أو أسبوعي أو شهري");
        if (r.RequireDriver && string.IsNullOrWhiteSpace(input.DriverPhone) && r.DriverId is null) throw new AppError(422, "driver_required", "سياسة حسابك تشترط ربط سائق بالمركبة: أدخل اسم السائق وجواله");
        var driverPhone = input.DriverPhone is { Length: > 0 } ? Ids.NormalizePhone(input.DriverPhone) ?? throw new AppError(422, "invalid_driver_phone", "جوال السائق غير صحيح") : null;

        var vehicle = await StepAsync(r, "create_vehicle", async key =>
        {
            try { return await syarah.CreateVehicleAsync(r.SyarahAccountId, input.Plate, input.FuelType, "المركبة الأولى", key, ct); }
            catch (SyarahRuleException e) when (e.Code is "INVALID_PLATE" or "PLATE_EXISTS" or "INVALID_FUEL") { throw new AppError(422, e.Code.ToLowerInvariant(), e.Message); }
        }, ct);
        r.FirstVehicleId = vehicle.Id; r.FirstVehiclePlate = vehicle.Plate; r.FirstVehicleFuel = vehicle.FuelType;
        await db.SaveChangesAsync(ct);
        await StepAsync(r, "set_policy", async _ =>
        {
            try { return await syarah.SetPolicyAsync(vehicle.Id, input.Period, input.Liters, ct); }
            catch (SyarahRuleException e) when (e.Code is "LIMIT_OUT_OF_RANGE" or "INVALID_PERIOD") { throw new AppError(422, e.Code.ToLowerInvariant(), e.Message); }
        }, ct);
        r.PolicyPeriod = input.Period; r.PolicyLiters = input.Liters;
        r.FirstVehicleSavedAt ??= DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        if (r.RequireNfc) await StepAsync(r, "issue_nfc", async _ => { await syarah.IssueNfcAsync(vehicle.Id, ct); return true; }, ct);
        if (driverPhone is not null)
        {
            var d = await StepAsync(r, "create_driver", key => syarah.CreateDriverAsync(r.SyarahAccountId, input.DriverName ?? "السائق", driverPhone, key, ct), ct);
            await StepAsync(r, "assign_driver", _ => syarah.AssignDriverAsync(vehicle.Id, d.Id, ct), ct);
            r.DriverId = d.Id;
        }
        await db.SaveChangesAsync(ct);
        await CheckReadinessAsync(r, ct);
    }

    /// <summary>الجاهزية من سيارة آب: حالة الحساب والمركبة، السياسة، الرصيد/الائتمان، NFC/السائق إن لزم</summary>
    public async Task<EligibilityInfo?> CheckReadinessAsync(Registration r, CancellationToken ct)
    {
        if (r.FirstVehicleId is null) return null;
        EligibilityInfo e;
        try { e = await syarah.EligibilityAsync(r.FirstVehicleId, ct); }
        catch (SyarahUnavailableException) { throw new AppError(503, "syarah_unavailable", "تعذر فحص الجاهزية الآن. طلبك محفوظ؛ أعد الفحص بعد قليل."); }
        r.ReadinessJson = JsonSerializer.Serialize(e); r.Ready = e.Eligible;
        if (e.Eligible) r.Status = "completed";
        if (r.AccountStatus != "active" && e.Conditions.FirstOrDefault(c => c.Code == "ACCOUNT_ACTIVE")?.Ok == true) r.AccountStatus = "active";
        r.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
        return e;
    }
    /// <summary>إصلاح شرط ناقص من نفس الشاشة: إصدار الشريحة أو ربط السائق</summary>
    public async Task FixAsync(Registration r, string code, string? driverName, string? driverPhone, CancellationToken ct)
    {
        if (r.FirstVehicleId is null) throw new AppError(409, "no_vehicle", "أضف المركبة أولًا");
        switch (code)
        {
            case "NFC_TAG": await syarah.IssueNfcAsync(r.FirstVehicleId, ct); break;
            case "DRIVER":
                var phone = Ids.NormalizePhone(driverPhone) ?? throw new AppError(422, "invalid_driver_phone", "جوال السائق غير صحيح");
                var d = await StepAsync(r, "create_driver", key => syarah.CreateDriverAsync(r.SyarahAccountId!, driverName ?? "السائق", phone, key, ct), ct);
                await StepAsync(r, "assign_driver", _ => syarah.AssignDriverAsync(r.FirstVehicleId, d.Id, ct), ct);
                r.DriverId = d.Id; break;
            default: throw new AppError(422, "not_fixable", "هذا الشرط يُستكمل من سيارة آب");
        }
        await db.SaveChangesAsync(ct);
        await CheckReadinessAsync(r, ct);
    }

    /// <summary>«كمّل»: يعيد آخر خطوة لم تنجح بنفس مفتاح منع التكرار</summary>
    public async Task ContinueAsync(Registration r, CancellationToken ct)
    {
        await ReprocessPendingAsync(r, ct);
        var v = View(r);
        if (v.Next == "create_account") await OpenAccountAsync(r, ct);
        else if (v.Next is "readiness" or "pending_review") await CheckReadinessAsync(r, ct);
        else if (v.Next == "first_vehicle" && r.FirstVehicleId is not null && r.PolicyPeriod is not null) await CheckReadinessAsync(r, ct);
    }

    // ---------------- العرض ----------------
    public record FieldView(string Key, string Label, string? Value, string? Source, string? DocName, int? Page, string Status, List<Candidate>? Candidates);
    public record DocView(Guid Id, string Kind, string KindLabel, string Name, string Status, string? Error, int? Pages, List<string> Flags, bool Replaced);
    public record RegView(Guid Id, string Ref, string Next, string StepLabel, int Stage, List<FieldView> Fields, List<FieldView> Missing, List<DocView> Documents, string ReviewHash, bool Reviewed,
        bool PhoneVerified, string? MaskedPhone, object? Account, object? Existing, object? Vehicle, EligibilityInfo? Readiness, string? LastError, object Timing, bool Ready);

    public static readonly Dictionary<string, string> StepLabels = new()
    {
        ["upload"] = "رفع المستندات", ["processing"] = "قراءة المستندات", ["review"] = "مراجعة البيانات", ["verify_phone"] = "التحقق من الجوال", ["create_account"] = "فتح الحساب في سيارة آب",
        ["link_account"] = "ربط حسابك القائم", ["pending_review"] = "مراجعة سيارة آب", ["first_vehicle"] = "إضافة أول مركبة", ["readiness"] = "فحص الجاهزية", ["blocked"] = "السجل غير نشط", ["done"] = "جاهز للتعبئة",
    };

    public static RegView View(Registration r)
    {
        var docs = r.Documents.OrderBy(d => d.CreatedAt).Select(d => new DocView(d.Id, d.Kind, DocLabel.GetValueOrDefault(d.Kind, "مستند"), d.FileName, d.Status, d.Error, d.Pages, d.Flags, d.Replaced)).ToList();
        var fields = Labels.Keys.Select(k =>
        {
            var f = r.Fields.GetValueOrDefault(k);
            var status = f?.Value is null ? (Required.Contains(k) ? "missing" : "optional") : f.Conflicts is { Count: > 1 } ? "conflict" : f.Guessed ? "confirm" : "ok";
            return new FieldView(k, Labels[k], f?.Value, f?.Source, f?.DocName, f?.Page, status, f?.Conflicts);
        }).ToList();
        // العنوان المختصر يكفي عن تفاصيل العنوان؛ المدينة مطلوبة دائمًا
        var missing = fields.Where(f => f.Status is "missing" or "conflict").ToList();
        var hash = ReviewHash(r);
        var reviewed = r.ReviewHash == hash;
        var active = docs.Where(d => !d.Replaced).ToList();
        var crStatus = r.Documents.Where(d => !d.Replaced && d.Kind == "cr" && d.ExtractionJson != null).SelectMany(d => JsonSerializer.Deserialize<List<Extracted>>(d.ExtractionJson!)!).FirstOrDefault(f => f.Key == "crStatus")?.Value;
        EligibilityInfo? readiness = r.ReadinessJson is null ? null : JsonSerializer.Deserialize<EligibilityInfo>(r.ReadinessJson);
        string next =
            active.Count == 0 && r.Fields.Count == 0 ? "upload" :
            active.Any(d => d.Status == "pending_read") && missing.Count > 0 ? "processing" :
            crStatus is "suspended" or "expired" ? "blocked" :
            missing.Count > 0 || !reviewed ? (r.SyarahAccountId is null ? "review" : "first_vehicle") :
            r.PhoneVerifiedAt is null ? "verify_phone" :
            r.SyarahAccountId is null ? (r.ExistingAccountId is not null ? "link_account" : "create_account") :
            r.AccountStatus == "pending_review" ? "pending_review" :
            r.FirstVehicleId is null || r.PolicyPeriod is null ? "first_vehicle" :
            !r.Ready ? "readiness" : "done";
        if (r.SyarahAccountId is not null && next == "review") next = "first_vehicle";
        var stage = next switch { "upload" or "processing" or "review" or "blocked" => 1, "verify_phone" or "create_account" or "link_account" => 2, "pending_review" or "first_vehicle" => 3, _ => 4 };
        return new RegView(r.Id, r.Ref, next, StepLabels[next], stage, fields, missing, docs, hash, reviewed, r.PhoneVerifiedAt is not null, Ids.MaskPhone(r.VerifiedPhone ?? r.Fields.GetValueOrDefault("phone")?.Value),
            r.SyarahAccountId is null ? null : new { accountId = r.SyarahAccountId, status = r.AccountStatus, mode = r.AccountMode, requireDriver = r.RequireDriver, requireNfc = r.RequireNfc },
            r.ExistingAccountId is null || r.SyarahAccountId is not null ? null : new { accountId = r.ExistingAccountId, maskedPhone = r.ExistingMaskedPhone, linkSent = r.LinkRequestId is not null },
            r.FirstVehicleId is null ? null : new { id = r.FirstVehicleId, plate = r.FirstVehiclePlate, fuelType = r.FirstVehicleFuel, period = r.PolicyPeriod, liters = r.PolicyLiters, driverId = r.DriverId },
            readiness, r.LastError,
            new { firstUploadAt = r.FirstUploadAt, firstVehicleSavedAt = r.FirstVehicleSavedAt, seconds = r.FirstUploadAt is { } a && r.FirstVehicleSavedAt is { } b ? Math.Round((b - a).TotalSeconds, 1) : (double?)null },
            r.Ready);
    }
}
