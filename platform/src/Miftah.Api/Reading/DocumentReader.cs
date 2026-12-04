namespace Miftah.Api.Reading;

public record ReadResult(string Status, string Kind, int Pages, List<Extracted> Fields, List<string> Managers, List<string> Flags, string? Error, string Method);

/// <summary>يقرأ المستند: نص PDF مباشرة، وإلا قراءة ضوئية للصور وملفات PDF الممسوحة</summary>
public class DocumentReader(Ocr ocr, IConfiguration cfg)
{
    readonly int maxPages = cfg.GetValue("Upload:MaxPages", 10);

    public async Task<ReadResult> ReadAsync(byte[] data, string mime, CancellationToken ct)
    {
        List<TextLine> lines; int pages = 1; string method;
        if (mime == "application/pdf")
        {
            var pdf = PdfTextReader.Read(data, maxPages);
            if (pdf.Encrypted) return new("rejected", "unknown", 0, [], [], [], "الملف محمي بكلمة مرور. ارفع نسخة بدون حماية.", "none");
            pages = pdf.Pages;
            if (pdf.HasText) { lines = pdf.Lines; method = "pdf_text"; }
            else if (ocr.Available) { lines = await ocr.ScannedPdfAsync(data, Math.Min(pages, 3), ct); method = "ocr"; }
            else return new("needs_review", "unknown", pages, [], [], [], "ملف ممسوح ولا تتوفر قراءة ضوئية، أدخل البيانات الناقصة.", "none");
        }
        else
        {
            if (!ocr.Available) return new("needs_review", "unknown", 1, [], [], [], "قراءة الصور غير متاحة، أدخل البيانات الناقصة.", "none");
            lines = await ocr.ImageAsync(data, ct); method = "ocr";
        }
        var ex = FieldRules.Extract(lines);
        var status = ex.Kind == "unknown" ? "needs_review" : ex.Fields.Count == 0 ? "needs_review" : "read";
        return new(status, ex.Kind, pages, ex.Fields, ex.Managers, ex.Flags, ex.Kind == "unknown" ? "لم نتعرف على نوع المستند" : null, method);
    }
}
