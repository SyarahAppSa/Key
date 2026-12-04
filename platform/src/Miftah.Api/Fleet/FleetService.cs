using System.Text.Json;
using ClosedXML.Excel;
using Microsoft.EntityFrameworkCore;
using Miftah.Api.Data;
using Miftah.Api.Infra;
using Miftah.Api.Syarah;

namespace Miftah.Api.Fleet;

/// <summary>بوابة العميل: الأسطول والسائقون والحدود والاستيراد من Excel — كل البيانات من سيارة آب مباشرة</summary>
public class FleetService(MiftahDb db, ISyarahClient syarah, AuditLog audit)
{
    public static readonly Dictionary<string, string> FuelLabel = new() { ["gasoline91"] = "بنزين ٩١", ["gasoline95"] = "بنزين ٩٥", ["diesel"] = "ديزل" };
    public static readonly Dictionary<string, string> PeriodLabel = new() { ["daily"] = "يومي", ["weekly"] = "أسبوعي", ["monthly"] = "شهري" };

    public static void RequireWrite(PortalUser u) { if (u.Role == "viewer") throw new AppError(403, "forbidden", "صلاحيتك اطلاع فقط"); }

    public async Task<object> OverviewAsync(PortalUser u, CancellationToken ct)
    {
        var acc = await syarah.GetAccountAsync(u.SyarahAccountId, ct);
        var vehicles = await syarah.ListVehiclesAsync(u.SyarahAccountId, ct);
        var drivers = await syarah.ListDriversAsync(u.SyarahAccountId, ct);
        var tx = await syarah.TransactionsAsync(u.SyarahAccountId, DateTimeOffset.UtcNow.AddDays(-7), DateTimeOffset.UtcNow.AddMinutes(1), ct);
        return new
        {
            account = new { acc.AccountId, acc.Name, acc.Status, acc.PaymentMode, acc.BalanceSar, acc.CreditLimitSar, acc.FleetPolicy },
            counts = new { vehicles = vehicles.Count, active = vehicles.Count(v => v.Status == "active"), noPolicy = vehicles.Count(v => v.Policy is null), drivers = drivers.Count },
            week = new { liters = tx.Where(t => t.Status == "approved").Sum(t => t.Liters), sar = tx.Where(t => t.Status == "approved").Sum(t => t.AmountSar), declined = tx.Count(t => t.Status == "declined") },
        };
    }
    public async Task<object> VehiclesAsync(PortalUser u, CancellationToken ct)
    {
        var vehicles = await syarah.ListVehiclesAsync(u.SyarahAccountId, ct);
        var drivers = (await syarah.ListDriversAsync(u.SyarahAccountId, ct)).ToDictionary(d => d.Id, d => d.Name);
        return vehicles.Select(v => new
        {
            v.Id, v.Plate, v.Label, v.FuelType, fuel = FuelLabel.GetValueOrDefault(v.FuelType, v.FuelType), v.Status,
            policy = v.Policy is null ? null : new { v.Policy.Period, v.Policy.Liters, text = $"{PeriodLabel[v.Policy.Period]} {v.Policy.Liters:0.##} لتر" },
            nfc = v.NfcTag is not null, driver = v.DriverId is not null ? drivers.GetValueOrDefault(v.DriverId) : null,
        });
    }
    public Task<EligibilityInfo> EligibilityAsync(PortalUser u, string vehicleId, CancellationToken ct) => OwnedVehicle(u, vehicleId, ct).ContinueWith(_ => syarah.EligibilityAsync(vehicleId, ct)).Unwrap();
    async Task<VehicleInfo> OwnedVehicle(PortalUser u, string vid, CancellationToken ct) =>
        (await syarah.ListVehiclesAsync(u.SyarahAccountId, ct)).FirstOrDefault(v => v.Id == vid) ?? throw new AppError(404, "not_found", "المركبة غير موجودة في حسابك");

    public record VehicleBody(string Plate, string FuelType, string Period, decimal Liters, string? Label, string? DriverName, string? DriverPhone);
    public async Task<object> AddVehicleAsync(PortalUser u, VehicleBody b, string requestKey, CancellationToken ct)
    {
        RequireWrite(u);
        var key = $"portal:{u.SyarahAccountId}:{requestKey}";
        var v = await syarah.CreateVehicleAsync(u.SyarahAccountId, b.Plate, b.FuelType, b.Label, key + ":vehicle", ct);
        await syarah.SetPolicyAsync(v.Id, b.Period, b.Liters, ct);
        var acc = await syarah.GetAccountAsync(u.SyarahAccountId, ct);
        if (acc.FleetPolicy.RequireNfc) await syarah.IssueNfcAsync(v.Id, ct);
        if (Ids.NormalizePhone(b.DriverPhone) is { } ph)
        {
            var d = await syarah.CreateDriverAsync(u.SyarahAccountId, b.DriverName ?? "السائق", ph, key + ":driver", ct);
            await syarah.AssignDriverAsync(v.Id, d.Id, ct);
        }
        await audit.WriteAsync(u.Id, u.Role, "vehicle.add", v.Id, null, ct: ct);
        return new { vehicle = v, eligibility = await syarah.EligibilityAsync(v.Id, ct) };
    }
    public async Task<object> SetPolicyAsync(PortalUser u, string vid, string period, decimal liters, CancellationToken ct)
    {
        RequireWrite(u); var before = await OwnedVehicle(u, vid, ct);
        var v = await syarah.SetPolicyAsync(vid, period, liters, ct);
        await audit.WriteAsync(u.Id, u.Role, "vehicle.policy", vid, null, detail: JsonSerializer.Serialize(new { from = before.Policy, to = v.Policy }), ct: ct);
        return v;
    }
    public async Task<object> DriversAsync(PortalUser u, CancellationToken ct) => await syarah.ListDriversAsync(u.SyarahAccountId, ct);
    public async Task<object> AddDriverAsync(PortalUser u, string name, string phone, string? vehicleId, CancellationToken ct)
    {
        RequireWrite(u);
        var ph = Ids.NormalizePhone(phone) ?? throw new AppError(422, "invalid_phone", "جوال السائق غير صحيح");
        var d = await syarah.CreateDriverAsync(u.SyarahAccountId, name, ph, $"portal:{u.SyarahAccountId}:driver:{ph}", ct);
        if (vehicleId is not null) { await OwnedVehicle(u, vehicleId, ct); await syarah.AssignDriverAsync(vehicleId, d.Id, ct); }
        await audit.WriteAsync(u.Id, u.Role, "driver.add", d.Id, null, ct: ct);
        return d;
    }
    public async Task<RefuelResult> TestRefuelAsync(PortalUser u, string vid, decimal liters, CancellationToken ct)
    {
        await OwnedVehicle(u, vid, ct);
        var r = await syarah.TestRefuelAsync(vid, liters, $"testrefuel:{vid}:{Guid.NewGuid():N}", ct);
        await audit.WriteAsync(u.Id, u.Role, "vehicle.test_refuel", vid, null, r.Status, r.DeclineCode, ct);
        return r;
    }

    // ---------------- الاستيراد من Excel ----------------
    public static readonly string[] Columns = ["اللوحة", "نوع الوقود", "الفترة", "الحد باللتر", "اسم السائق", "جوال السائق", "الفرع أو الوصف"];
    public static byte[] Template()
    {
        using var wb = new XLWorkbook();
        var ws = wb.AddWorksheet("المركبات");
        ws.RightToLeft = true;
        for (var i = 0; i < Columns.Length; i++) ws.Cell(1, i + 1).Value = Columns[i];
        ws.Cell(2, 1).Value = "أ ب ح 1234"; ws.Cell(2, 2).Value = "ديزل"; ws.Cell(2, 3).Value = "يومي"; ws.Cell(2, 4).Value = 60; ws.Cell(2, 7).Value = "فرع الرياض";
        ws.Row(1).Style.Font.Bold = true; ws.Columns().AdjustToContents();
        using var ms = new MemoryStream(); wb.SaveAs(ms); return ms.ToArray();
    }
    public class ImportRow
    {
        public int Row { get; set; }
        public string Plate { get; set; } = ""; public string? FuelType { get; set; } public string? Period { get; set; } public decimal Liters { get; set; }
        public string? DriverName { get; set; } public string? DriverPhone { get; set; } public string? Label { get; set; }
        public List<string> Errors { get; set; } = []; public string Status { get; set; } = "ok"; // ok | error | saved | failed
        public string? VehicleId { get; set; } public string? Error { get; set; } public Dictionary<string, string> Steps { get; set; } = [];
    }
    static string? MapFuel(string s) { var f = Arabic.Fold(s).Replace(" ", ""); return f.Contains("ديزل") || f == "diesel" ? "diesel" : f.Contains("95") ? "gasoline95" : f.Contains("91") ? "gasoline91" : null; }
    static string? MapPeriod(string s) { var f = Arabic.Fold(s); return f.Contains("يوم") || f == "daily" ? "daily" : f.Contains("اسبوع") || f == "weekly" ? "weekly" : f.Contains("شهر") || f == "monthly" ? "monthly" : null; }
    static string? PlateKey(string p)
    {
        var letters = new string(Arabic.Fold(p).Where(c => c is >= 'ء' and <= 'ي').ToArray());
        var digits = new string(Arabic.LatinDigits(p).Where(char.IsAsciiDigit).ToArray());
        return letters.Length is >= 1 and <= 3 && digits.Length is >= 1 and <= 4 ? letters + digits : null;
    }

    public async Task<ImportBatch> PreviewAsync(PortalUser u, byte[] file, CancellationToken ct)
    {
        RequireWrite(u);
        List<ImportRow> rows = [];
        try
        {
            using var wb = new XLWorkbook(new MemoryStream(file));
            var ws = wb.Worksheets.First();
            var head = ws.Row(1).Cells(1, Columns.Length).Select(c => Arabic.Fold(c.GetString())).ToList();
            int Col(string name) => head.FindIndex(h => h == Arabic.Fold(name)) + 1;
            int cPlate = Col("اللوحة"), cFuel = Col("نوع الوقود"), cPeriod = Col("الفترة"), cLit = Col("الحد باللتر"), cDn = Col("اسم السائق"), cDp = Col("جوال السائق"), cLabel = Col("الفرع أو الوصف");
            if (cPlate == 0 || cFuel == 0) throw new AppError(422, "bad_template", "استخدم قالب مفتاح: أعمدة اللوحة ونوع الوقود والفترة والحد مطلوبة");
            foreach (var row in ws.RowsUsed().Skip(1).Take(500))
            {
                string Cell(int c) => c == 0 ? "" : Arabic.Clean(row.Cell(c).GetString());
                var r = new ImportRow { Row = row.RowNumber(), Plate = Cell(cPlate), FuelType = MapFuel(Cell(cFuel)), Period = cPeriod == 0 ? null : MapPeriod(Cell(cPeriod)), DriverName = Cell(cDn), DriverPhone = Cell(cDp), Label = Cell(cLabel) };
                if (r.Plate == "" && Cell(cFuel) == "") continue;
                if (PlateKey(r.Plate) is null) r.Errors.Add("رقم اللوحة غير صالح");
                if (r.FuelType is null) r.Errors.Add("نوع الوقود: ديزل أو بنزين ٩١ أو بنزين ٩٥");
                if (r.Period is null) r.Errors.Add("الفترة: يومي أو أسبوعي أو شهري");
                if (!decimal.TryParse(Arabic.LatinDigits(Cell(cLit)), out var l) || l <= 0) r.Errors.Add("الحد باللتر رقم أكبر من صفر"); else r.Liters = l;
                var max = r.Period switch { "daily" => 500, "weekly" => 2500, _ => 10000 };
                if (r.Liters > max) r.Errors.Add($"الحد أعلى من المسموح ({max} لتر)");
                if (r.DriverPhone is { Length: > 0 } && Ids.NormalizePhone(r.DriverPhone) is null) r.Errors.Add("جوال السائق غير صحيح");
                rows.Add(r);
            }
        }
        catch (AppError) { throw; }
        catch (Exception) { throw new AppError(422, "bad_file", "تعذر قراءة الملف. ارفع ملف Excel (xlsx) من القالب"); }
        if (rows.Count == 0) throw new AppError(422, "empty", "الملف لا يحتوي صفوفًا");
        var existing = (await syarah.ListVehiclesAsync(u.SyarahAccountId, ct)).Select(v => PlateKey(v.Plate)).ToHashSet();
        foreach (var g in rows.GroupBy(r => PlateKey(r.Plate)).Where(g => g.Key is not null && g.Count() > 1)) foreach (var r in g.Skip(1)) r.Errors.Add("اللوحة مكررة في الملف");
        foreach (var r in rows) { if (PlateKey(r.Plate) is { } k && existing.Contains(k)) r.Errors.Add("اللوحة مسجلة في حسابك"); r.Status = r.Errors.Count > 0 ? "error" : "ok"; }
        var b = new ImportBatch { Id = Guid.NewGuid(), AccountId = u.SyarahAccountId, UserId = u.Id, FileSha256 = Ids.Sha256(file), RowsJson = JsonSerializer.Serialize(rows), CreatedAt = DateTimeOffset.UtcNow };
        db.ImportBatches.Add(b); await db.SaveChangesAsync(ct);
        return b;
    }
    public async Task<ImportBatch> BatchAsync(PortalUser u, Guid id, CancellationToken ct) =>
        await db.ImportBatches.FirstOrDefaultAsync(b => b.Id == id && b.AccountId == u.SyarahAccountId, ct) ?? throw new AppError(404, "not_found", "الدفعة غير موجودة");

    /// <summary>الاعتماد: يحفظ الصفوف السليمة فقط؛ كل صف بمفاتيح منع تكرار، وإعادة المحاولة تكمل الصفوف المتعثرة فقط</summary>
    public async Task<ImportBatch> CommitAsync(PortalUser u, Guid id, CancellationToken ct)
    {
        RequireWrite(u);
        var b = await BatchAsync(u, id, ct);
        var rows = JsonSerializer.Deserialize<List<ImportRow>>(b.RowsJson)!;
        var acc = await syarah.GetAccountAsync(u.SyarahAccountId, ct);
        b.Status = "running"; await db.SaveChangesAsync(ct);
        foreach (var r in rows.Where(r => r.Status is "ok" or "failed"))
        {
            var key = $"import:{b.Id:N}:{r.Row}";
            try
            {
                if (r.VehicleId is null) { r.VehicleId = (await syarah.CreateVehicleAsync(u.SyarahAccountId, r.Plate, r.FuelType!, r.Label, key + ":vehicle", ct)).Id; r.Steps["vehicle"] = "done"; }
                await syarah.SetPolicyAsync(r.VehicleId, r.Period!, r.Liters, ct); r.Steps["policy"] = "done";
                if (acc.FleetPolicy.RequireNfc) { await syarah.IssueNfcAsync(r.VehicleId, ct); r.Steps["nfc"] = "done"; }
                if (Ids.NormalizePhone(r.DriverPhone) is { } ph)
                {
                    var d = await syarah.CreateDriverAsync(u.SyarahAccountId, r.DriverName is { Length: > 0 } n ? n : "السائق", ph, key + ":driver", ct);
                    await syarah.AssignDriverAsync(r.VehicleId, d.Id, ct); r.Steps["driver"] = "done";
                }
                r.Status = "saved"; r.Error = null;
            }
            catch (SyarahRuleException e) { r.Status = "error"; r.Error = e.Message; }
            catch (SyarahUnavailableException e) { r.Status = "failed"; r.Error = e.Message; }
            b.RowsJson = JsonSerializer.Serialize(rows); await db.SaveChangesAsync(ct);
        }
        b.Status = rows.Any(r => r.Status is "failed" or "error") ? "completed_with_errors" : "completed";
        b.FinishedAt = DateTimeOffset.UtcNow; b.RowsJson = JsonSerializer.Serialize(rows);
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(u.Id, u.Role, "fleet.import", b.Id.ToString(), null, b.Status, JsonSerializer.Serialize(new { saved = rows.Count(r => r.Status == "saved"), errors = rows.Count(r => r.Status != "saved") }), ct);
        return b;
    }
    public static object BatchView(ImportBatch b)
    {
        var rows = JsonSerializer.Deserialize<List<ImportRow>>(b.RowsJson)!;
        return new { b.Id, b.Status, total = rows.Count, ok = rows.Count(r => r.Status == "ok"), saved = rows.Count(r => r.Status == "saved"), errors = rows.Count(r => r.Status == "error"), failed = rows.Count(r => r.Status == "failed"), rows };
    }
}
