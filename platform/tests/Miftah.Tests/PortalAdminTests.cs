using Microsoft.Extensions.DependencyInjection;
using System.Net.Http.Json;
using System.Text.Json;
using ClosedXML.Excel;
using Xunit.Abstractions;

namespace Miftah.Tests;

[Collection("platform")]
public class PortalAdminTests(ITestOutputHelper o)
{
    readonly Platform p = PlatformFixture.P;
    async Task<HttpClient> Owner(string id = "PU-DEMO-OWNER") { var c = p.Client(); await (await c.Post("/api/session/demo-login", new { userId = id })).Json(); return c; }
    async Task<HttpClient> Staff(string id) { var c = p.Client(); await (await c.Post("/api/admin/login", new { staffId = id })).Json(); return c; }

    [Fact]
    public async Task Portal_overview_and_inquiries_answer_from_system()
    {
        var c = await Owner();
        var ov = await (await c.GetAsync("/api/portal/overview")).Json();
        Assert.True(ov.GetProperty("counts").GetProperty("vehicles").GetInt32() >= 12);
        var a = await (await c.Post("/api/ask", new { question = "ليش مركبة ما عبّت؟" })).Json();
        o.WriteLine(a.S("text"));
        Assert.Equal("refuel_failure", a.S("intent"));
        Assert.Equal("system", a.S("source"));
        Assert.Contains("NFC", a.S("text"));
        var spend = await (await c.Post("/api/ask", new { question = "كم صرفنا هذا الأسبوع؟" })).Json();
        Assert.Equal("spend", spend.S("intent"));
        Assert.Contains("لتر", spend.S("text"));
        // بلا مفاتيح ذكاء: السؤال المفتوح يحصل ردًا عامًا بدل خطأ
        var open = await (await c.Post("/api/ask", new { question = "اكتب لي قصيدة" })).Json();
        Assert.Equal("unknown", open.S("intent"));
    }

    [Fact]
    public async Task Viewer_cannot_write_and_excel_import_saves_valid_rows_only()
    {
        var viewer = await Owner("PU-DEMO-VIEW");
        Assert.Equal(403, (int)(await viewer.Post("/api/portal/drivers", new { name = "س", phone = "0550000000" })).StatusCode);

        var c = await Owner();
        var before = (await (await c.GetAsync("/api/portal/overview")).Json()).GetProperty("counts").GetProperty("vehicles").GetInt32();
        using var wb = new XLWorkbook();
        var ws = wb.AddWorksheet("المركبات");
        string[] head = ["اللوحة", "نوع الوقود", "الفترة", "الحد باللتر", "اسم السائق", "جوال السائق", "الفرع أو الوصف"];
        for (var i = 0; i < head.Length; i++) ws.Cell(1, i + 1).Value = head[i];
        object[][] rows = [["ر س ع 4001", "ديزل", "يومي", 80, "علي", "0551000001", "جدة"], ["ر س ع 4002", "بنزين 91", "أسبوعي", 300, "", "", ""], ["ر س ع 4001", "ديزل", "يومي", 80, "", "", ""], ["XYZ", "كيروسين", "سنوي", -1, "", "", ""], ["ر س ع 4003", "بنزين 95", "يومي", 900, "", "", ""]];
        for (var r = 0; r < rows.Length; r++) for (var k = 0; k < rows[r].Length; k++) ws.Cell(r + 2, k + 1).Value = XLCellValue.FromObject(rows[r][k]);
        using var ms = new MemoryStream(); wb.SaveAs(ms);
        using var form = new MultipartFormDataContent { { new ByteArrayContent(ms.ToArray()), "file", "fleet.xlsx" } };
        var pv = await (await c.PostAsync("/api/portal/import", form)).Json();
        Assert.Equal(5, pv.GetProperty("total").GetInt32());
        Assert.Equal(2, pv.GetProperty("ok").GetInt32());
        Assert.Equal(3, pv.GetProperty("errors").GetInt32());
        var done = await (await c.Post($"/api/portal/import/{pv.S("id")}/commit")).Json();
        Assert.Equal(2, done.GetProperty("saved").GetInt32());
        // إعادة الاعتماد لا تكرر المركبات
        var again = await (await c.Post($"/api/portal/import/{pv.S("id")}/commit")).Json();
        Assert.Equal(2, again.GetProperty("saved").GetInt32());
        var ov = await (await c.GetAsync("/api/portal/overview")).Json();
        Assert.Equal(before + 2, ov.GetProperty("counts").GetProperty("vehicles").GetInt32());
    }

    [Fact]
    public async Task Reports_schedule_runs_once_per_period()
    {
        var c = await Owner();
        var s = await (await c.Post("/api/portal/reports", new { frequency = "weekly", hour = 8, channel = "email", target = "noura@alnukhba.example" })).Json();
        var list = await (await c.GetAsync("/api/portal/reports")).Json();
        Assert.Contains("•", list[0].S("target"));
        // تشغيل الجدول مرتين لنفس الفترة = رسالة واحدة
        using var scope = p.Miftah.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<Miftah.Api.Data.MiftahDb>();
        var sched = await db.ReportSchedules.FindAsync(Guid.Parse(s.S("id")));
        var rs = scope.ServiceProvider.GetRequiredService<Miftah.Api.Reports.ReportService>();
        Assert.True(await rs.RunAsync(sched!, sched!.NextRunAt, default));
        Assert.False(await rs.RunAsync(sched, sched.NextRunAt, default));
        var now = await (await c.Post("/api/portal/reports/now", new { frequency = "weekly" })).Json();
        Assert.True(now.GetProperty("liters").GetDecimal() > 0);
    }

    [Fact]
    public async Task Admin_rbac_commands_need_impact_and_reason_and_are_audited()
    {
        var mon = await Staff("ST-MON");
        var board = await (await mon.GetAsync("/api/admin/board")).Json();
        Assert.Equal(7, board.GetProperty("services").GetArrayLength());
        Assert.Equal(403, (int)(await mon.Post("/api/admin/command", new { action = "feature.uploads", value = "off", confirm = true, reason = "تجربة" })).StatusCode);
        Assert.Equal(401, (int)(await p.Client().GetAsync("/api/admin/board")).StatusCode);
        var sup = await Staff("ST-SUP");
        Assert.Equal(403, (int)(await sup.GetAsync("/api/admin/staff")).StatusCode);

        var ops = await Staff("ST-OPS");
        var preview = await (await ops.Post("/api/admin/command", new { action = "feature.reading", value = "off", confirm = false })).Json();
        Assert.True(preview.GetProperty("needsConfirm").GetBoolean());
        Assert.Equal(422, (int)(await ops.Post("/api/admin/command", new { action = "feature.reading", value = "off", confirm = true, reason = "" })).StatusCode);
        await (await ops.Post("/api/admin/command", new { action = "feature.reading", value = "off", confirm = true, reason = "عطل في القراءة الضوئية" })).Json();
        try
        {
            // القراءة موقوفة: الملف يُحفظ بانتظار القراءة، ولا يُطلب إعادة رفعه
            var cust = p.Client();
            var v = await (await cust.Post("/api/reg")).Json();
            v = await cust.Upload($"/api/reg/{v.S("id")}/documents", Platform.Doc("01-cr-alofoq.pdf"));
            Assert.Equal("pending_read", v.GetProperty("documents")[0].S("status"));
            Assert.Equal("processing", v.S("next"));
            await (await ops.Post("/api/admin/command", new { action = "feature.reading", value = "on", confirm = true, reason = "عادت القراءة" })).Json();
            var r = await (await ops.Post($"/api/admin/registrations/{v.S("id")}/act", new { action = "reread" })).Json();
            Assert.Equal("read", r.GetProperty("view").GetProperty("documents")[0].S("status"));
        }
        finally { await ops.Post("/api/admin/command", new { action = "feature.reading", value = "on", confirm = true, reason = "إعادة الوضع" }); }

        var admin = await Staff("ST-ADMIN");
        var audit = await (await admin.GetAsync("/api/admin/audit")).Json();
        Assert.Contains(audit.EnumerateArray(), a => a.S("action") == "control.feature.reading" && a.S("reason") == "عطل في القراءة الضوئية");
        Assert.Contains(audit.EnumerateArray(), a => a.S("action") == "access.denied" && a.S("actor") == "ST-MON");
    }

    [Fact]
    public async Task Maintenance_blocks_customer_writes_but_keeps_state()
    {
        var ops = await Staff("ST-OPS");
        await (await ops.Post("/api/admin/command", new { action = "maintenance", value = "صيانة قصيرة، نرجع خلال ١٠ دقائق", confirm = true, reason = "تحديث قاعدة البيانات" })).Json();
        try
        {
            var r = await p.Client().Post("/api/reg");
            Assert.Equal(503, (int)r.StatusCode);
            Assert.Contains("صيانة", (await r.Json(503)).GetProperty("error").S("message"));
        }
        finally { await (await ops.Post("/api/admin/command", new { action = "maintenance", value = "off", confirm = true, reason = "انتهت الصيانة" })).Json(); }
        Assert.Equal(200, (int)(await p.Client().Post("/api/reg")).StatusCode);
    }
}
