using System.Diagnostics;
using System.Text;
using Miftah.Api.Infra;
using UglyToad.PdfPig;
using UglyToad.PdfPig.Content;

namespace Miftah.Api.Reading;

public record TextLine(string Text, int Page);
public record PdfText(int Pages, bool Encrypted, List<TextLine> Lines)
{
    public bool HasText => Lines.Sum(l => l.Text.Count(c => !char.IsWhiteSpace(c))) > 20;
}

/// <summary>نص ملفات PDF النصية بترتيب القراءة: الحروف تأتي بترتيب العرض (يسار←يمين) فنعيد ترتيبها منطقيًا للعربية</summary>
public static class PdfTextReader
{
    static bool IsLtr(string s) => s.Length > 0 && s.All(c => char.IsAsciiLetterOrDigit(c) || "@._+-/:".Contains(c));

    public static PdfText Read(byte[] pdf, int maxPages)
    {
        PdfDocument doc;
        try { doc = PdfDocument.Open(pdf); }
        catch (Exception e) when (e.GetType().Name.Contains("Password", StringComparison.OrdinalIgnoreCase) || e.Message.Contains("password", StringComparison.OrdinalIgnoreCase))
        { return new PdfText(0, true, []); }
        using (doc)
        {
            var lines = new List<TextLine>();
            var n = doc.NumberOfPages;
            for (var p = 1; p <= Math.Min(n, maxPages); p++)
            {
                var page = doc.GetPage(p);
                // السطر = خط أساس واحد (الحروف النازلة مثل «ر» و«ي» لها حدود سفلية مختلفة)
                foreach (var group in page.Letters.Where(l => !string.IsNullOrEmpty(l.Value))
                             .GroupBy(l => Math.Round(l.StartBaseLine.Y / 2)).OrderByDescending(g => g.Key))
                {
                    var line = Logical(group.OrderBy(l => l.StartBaseLine.X).ToList());
                    if (line.Length > 0) lines.Add(new TextLine(line, p));
                }
            }
            return new PdfText(n, false, lines);
        }
    }

    /// <summary>الحروف مرتبة من اليسار؛ نقسمها مقاطع (لاتيني/أرقام مقابل عربي)، نعكس ترتيب المقاطع، ونعكس الحروف داخل المقاطع العربية فقط (المحرف المركّب مثل «لا» يبقى كما هو)</summary>
    static string Logical(List<Letter> letters)
    {
        var runs = new List<(bool Ltr, List<string> Glyphs)>();
        double? lastRight = null;
        foreach (var l in letters)
        {
            var glyph = l.Value;
            var gap = lastRight is { } r && l.StartBaseLine.X - r > 8;
            lastRight = l.EndBaseLine.X;
            if (string.IsNullOrWhiteSpace(glyph)) { if (runs.Count > 0) runs[^1].Glyphs.Add(" "); continue; }
            var ltr = IsLtr(glyph);
            if (runs.Count == 0 || runs[^1].Ltr != ltr) runs.Add((ltr, []));
            if (gap) runs[^1].Glyphs.Add(" ");
            runs[^1].Glyphs.Add(glyph);
        }
        // المسافات بين مقطعين عربيين تبقى مع العربي
        var sb = new StringBuilder();
        for (var i = runs.Count - 1; i >= 0; i--)
        {
            var (ltr, g) = runs[i];
            var text = ltr ? string.Concat(g) : string.Concat(Enumerable.Reverse(g));
            if (sb.Length > 0 && !sb.ToString().EndsWith(' ') && !text.StartsWith(' ')) sb.Append(' ');
            sb.Append(text);
        }
        return Arabic.Clean(sb.ToString());
    }
}

/// <summary>القراءة الضوئية بـ Tesseract للصور وملفات PDF الممسوحة (عربي + إنجليزي)</summary>
public class Ocr(ILogger<Ocr> log)
{
    public bool Available { get; } = File.Exists("/usr/bin/tesseract") || File.Exists("/usr/local/bin/tesseract");

    public async Task<List<TextLine>> ImageAsync(byte[] image, CancellationToken ct)
    {
        var dir = Directory.CreateTempSubdirectory("mft-ocr-");
        try
        {
            var f = Path.Combine(dir.FullName, "in.img");
            await File.WriteAllBytesAsync(f, image, ct);
            var text = await RunAsync("tesseract", [f, "-", "-l", "ara+eng", "--psm", "6"], ct);
            return Split(text, 1);
        }
        finally { dir.Delete(true); }
    }

    public async Task<List<TextLine>> ScannedPdfAsync(byte[] pdf, int maxPages, CancellationToken ct)
    {
        var dir = Directory.CreateTempSubdirectory("mft-ocr-");
        try
        {
            var f = Path.Combine(dir.FullName, "in.pdf");
            await File.WriteAllBytesAsync(f, pdf, ct);
            await RunAsync("pdftoppm", ["-r", "250", "-gray", "-png", "-f", "1", "-l", maxPages.ToString(), f, Path.Combine(dir.FullName, "p")], ct);
            var lines = new List<TextLine>();
            var pages = dir.GetFiles("p*.png").OrderBy(x => x.Name).ToList();
            for (var i = 0; i < pages.Count; i++)
                lines.AddRange(Split(await RunAsync("tesseract", [pages[i].FullName, "-", "-l", "ara+eng", "--psm", "6"], ct), i + 1));
            return lines;
        }
        finally { dir.Delete(true); }
    }

    static List<TextLine> Split(string text, int page) =>
        text.Split('\n').Select(Arabic.Clean).Where(l => l.Length > 0).Select(l => new TextLine(l, page)).ToList();

    async Task<string> RunAsync(string cmd, string[] args, CancellationToken ct)
    {
        var psi = new ProcessStartInfo(cmd) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
        foreach (var a in args) psi.ArgumentList.Add(a);
        psi.Environment["OMP_THREAD_LIMIT"] = "1";
        using var p = Process.Start(psi)!;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(60));
        var output = await p.StandardOutput.ReadToEndAsync(timeout.Token);
        await p.WaitForExitAsync(timeout.Token);
        if (p.ExitCode != 0) { log.LogWarning("{Cmd} exited {Code}", cmd, p.ExitCode); throw new InvalidOperationException($"{cmd} failed"); }
        return output;
    }
}
