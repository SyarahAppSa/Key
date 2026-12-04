using Microsoft.Extensions.Logging.Abstractions;
using Miftah.Api.Reading;
using Xunit.Abstractions;

namespace Miftah.Tests;

public class ReadingTests(ITestOutputHelper o)
{
    public static string Doc(string n) => Path.Combine(AppContext.BaseDirectory, "../../../../../../demo/documents", n);
    static readonly DocumentReader Reader = new(new Ocr(NullLogger<Ocr>.Instance), new Microsoft.Extensions.Configuration.ConfigurationBuilder().Build());
    async Task<ReadResult> Read(string n) { var r = await Reader.ReadAsync(File.ReadAllBytes(Doc(n)), n.EndsWith(".pdf") ? "application/pdf" : "image/png", default); foreach (var f in r.Fields) o.WriteLine($"{n} {f.Key}={f.Value}"); return r; }
    static string? F(ReadResult r, string k) => r.Fields.FirstOrDefault(f => f.Key == k)?.Value;

    [Fact]
    public async Task Cr()
    {
        var r = await Read("01-cr-alofoq.pdf");
        Assert.Equal("cr", r.Kind);
        Assert.Equal("1010987654", F(r, "crNumber"));
        Assert.Equal("شركة الأفق للنقل المحدودة", F(r, "companyName"));
        Assert.Equal("active", F(r, "crStatus"));
        Assert.Contains("سالم عبدالله القحطاني", r.Managers);
    }
    [Fact]
    public async Task Vat()
    {
        var r = await Read("02-vat-alofoq.pdf");
        Assert.Equal("vat", r.Kind);
        Assert.Equal("310987654300003", F(r, "vatNumber"));
        Assert.Equal("1010987654", F(r, "crNumber"));
    }
    [Fact]
    public async Task AddressImage()
    {
        var r = await Read("03-address-alofoq.png");
        Assert.Equal("address", r.Kind);
        Assert.Equal("RAKA2929", F(r, "addrShortCode"));
        Assert.Equal("2929", F(r, "addrBuildingNo"));
    }
    [Fact]
    public async Task InjectionIgnored()
    {
        var r = await Read("08-cr-injection.pdf");
        Assert.Contains("untrusted_instructions_ignored", r.Flags);
    }
}
