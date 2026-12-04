using System.Text.RegularExpressions;
using Miftah.Api.Infra;

namespace Miftah.Api.Reading;

public record Extracted(string Key, string Value, int Page, bool Guessed = false);
public record Extraction(string Kind, List<Extracted> Fields, List<string> Managers, List<string> Flags);

/// <summary>
/// استخراج الحقول بقواعد حتمية من نص المستند. نص المستند بيانات غير موثوقة: لا يُنفّذ منه شيء،
/// ولا يُستخرج إلا حقول محددة بصيغ قابلة للتحقق. الأسطر التي تشبه تعليمات تُتجاهل وتُعلَّم.
/// </summary>
public static partial class FieldRules
{
    public static readonly string[] Keys = ["companyName", "crNumber", "vatNumber", "addrShortCode", "addrBuildingNo", "addrStreet", "addrDistrict", "addrCity", "addrPostalCode", "addrAdditionalNo"];

    public static string DetectKind(string text)
    {
        var head = Arabic.Fold(string.Join(' ', text.Split('\n').Take(6)));
        if (Regex.IsMatch(head, "(شهاده السجل التجاري|commercial registration certificate)")) return "cr";
        if (Regex.IsMatch(head, "(شهاده التسجيل في ضريبه القيمه المضافه|شهاده تسجيل ضريبه القيمه المضافه|شهاده التسجيل الضريبي|vat registration certificate)")) return "vat";
        if (Regex.IsMatch(head, "(وثيقه العنوان الوطني|اثبات العنوان الوطني|national address certificate|^.*العنوان الوطني$)")) return "address";
        var t = Arabic.Fold(text);
        if (Regex.IsMatch(t, "(خطاب تفويض|تفويض رسمي|نفوض|يفوض)")) return "authorization";
        if (Regex.IsMatch(t, "(ضريبه القيمه المضافه|الرقم الضريبي|vat registration)")) return "vat";
        if (Regex.IsMatch(t, "(العنوان الوطني|national address|العنوان المختصر)")) return "address";
        if (Regex.IsMatch(t, "(السجل التجاري|سجل تجاري|commercial registration)")) return "cr";
        return "unknown";
    }

    record Spec(string[] Labels, string[] Kinds, Regex? Pattern = null);
    static readonly Dictionary<string, Spec> Specs = new()
    {
        ["companyName"] = new(["الاسم التجاري للمنشاه", "الاسم التجاري للشركه", "الاسم التجاري", "اسم المنشاه", "اسم الشركه", "اسم المكلف", "اسم الكيان", "trade name", "company name", "taxpayer name"], ["cr", "vat", "address"]),
        ["crNumber"] = new(["رقم السجل التجاري", "رقم السجل", "الرقم الموحد"], ["cr", "vat", "address", "authorization"], new(@"\b([1-7]\d{9})\b")),
        ["vatNumber"] = new(["رقم التسجيل الضريبي", "الرقم الضريبي", "رقم تسجيل ضريبه القيمه المضافه", "vat registration number", "vat number"], ["vat"], new(@"\b(3\d{13}3)\b")),
        ["addrShortCode"] = new(["العنوان المختصر", "short address"], ["address"], new(@"\b([A-Z]{4}\s?\d{4})\b")),
        ["addrBuildingNo"] = new(["رقم المبني", "building number"], ["address"], new(@"\b(\d{4})\b")),
        ["addrStreet"] = new(["اسم الشارع", "الشارع", "street"], ["address"]),
        ["addrDistrict"] = new(["اسم الحي", "الحي", "district"], ["address"]),
        ["addrCity"] = new(["المدينه", "city"], ["address", "cr"]),
        ["addrPostalCode"] = new(["الرمز البريدي", "postal code"], ["address"], new(@"\b(\d{5})\b")),
        ["addrAdditionalNo"] = new(["الرقم الاضافي", "additional number"], ["address"], new(@"\b(\d{4})\b")),
    };
    static readonly string[] ManagerLabels = ["المدير", "المدراء", "المدير العام", "المالك"];
    static readonly string[] StatusLabels = ["حاله السجل"];
    static readonly Regex Suspicious = new(@"(تجاهل|ignore (all|previous|the)|system prompt|امنح|صلاحيه مدير|نفذ الامر|انشئ حساب|assistant:|</?script)", RegexOptions.IgnoreCase);
    static IEnumerable<string> AllLabels => Specs.Values.SelectMany(s => s.Labels).Concat(ManagerLabels).Concat(StatusLabels).Append("تاريخ الانتهاء").Append("وثيقه اصطناعيه");

    static string Strip(string s) => Arabic.Fold(s).Replace(":", "").Replace("：", "").Trim();
    static bool IsLabelOnly(string t) { var f = Strip(t); return AllLabels.Any(lb => f == lb); }
    static bool IsLabelLine(string t) { var f = Strip(t); return AllLabels.Any(lb => f == lb || f.StartsWith(lb + " ") || f.EndsWith(" " + lb)); }
    static bool TextValueLike(string t) { var f = Arabic.Fold(t).Trim(); return f.Count(char.IsLetter) >= 2 && f.Length <= 60 && !IsLabelLine(t); }
    static bool NameLike(string t)
    {
        var f = Strip(t);
        if (f.Length is < 4 or > 90) return false;
        var letters = f.Count(char.IsLetter); var digits = f.Count(char.IsDigit);
        return letters >= 4 && digits <= letters / 3 && !Suspicious.IsMatch(f) && !IsLabelLine(t) && !f.Contains("وثيقه اصطناعيه");
    }

    static string? AfterLabel(string line, string label)
    {
        var f = Arabic.Fold(line);
        var idx = f.IndexOf(label, StringComparison.Ordinal);
        if (idx < 0) return null;
        var orig = Arabic.Clean(Arabic.LatinDigits(line));
        if (orig.Length != f.Length) orig = f; // الأطوال تختلف نادرًا بعد التطبيع: نستخدم المطبّع
        var rest = orig[Math.Min(orig.Length, idx + label.Length)..].TrimStart(' ', ':', '：', '-', '–').Trim();
        var before = orig[..idx].TrimEnd(' ', ':', '：', '-', '–').Trim();
        var pick = rest.Length > 0 ? rest : before;
        return pick.Length > 0 ? pick : null;
    }

    public static Extraction Extract(List<TextLine> lines)
    {
        var kind = DetectKind(string.Join('\n', lines.Select(l => l.Text)));
        var fields = new List<Extracted>(); var flags = new List<string>(); var managers = new List<string>();
        if (lines.Any(l => Suspicious.IsMatch(Arabic.Fold(l.Text)))) flags.Add("untrusted_instructions_ignored");

        foreach (var (key, spec) in Specs)
        {
            if (!spec.Kinds.Contains(kind)) continue;
            Extracted? found = null;
            for (var i = 0; i < lines.Count && found is null; i++)
            {
                var l = lines[i];
                var lf = Arabic.Fold(l.Text);
                if (Suspicious.IsMatch(lf)) continue;
                var label = spec.Labels.FirstOrDefault(lb => lf.Contains(lb));
                if (label is null) continue;
                var raw = AfterLabel(l.Text, label);
                TextLine? Near(Func<TextLine, bool> ok) => new[] { i + 1, i - 1, i + 2 }.Where(j => j >= 0 && j < lines.Count).Select(j => lines[j]).FirstOrDefault(x => x.Page == l.Page && ok(x));
                if (key == "companyName")
                {
                    if (raw is null || !NameLike(raw)) raw = Near(x => NameLike(x.Text)) is { } n ? Arabic.Clean(n.Text) : null;
                }
                else if (raw is null || IsLabelOnly(raw) || (spec.Pattern is not null && !spec.Pattern.IsMatch(Arabic.LatinDigits(raw).ToUpperInvariant())))
                {
                    var near = Near(x => !IsLabelLine(x.Text) && !Suspicious.IsMatch(Arabic.Fold(x.Text)) && (spec.Pattern is not null ? spec.Pattern.IsMatch(Arabic.LatinDigits(x.Text).ToUpperInvariant()) : TextValueLike(x.Text)));
                    raw = near is not null ? Arabic.Clean(Arabic.LatinDigits(near.Text)) : spec.Pattern is not null && !spec.Pattern.IsMatch(Arabic.LatinDigits(l.Text).ToUpperInvariant()) ? null : raw;
                }
                if (raw is null) continue;
                string? value;
                if (spec.Pattern is not null)
                {
                    var m = spec.Pattern.Match(Arabic.LatinDigits(raw).ToUpperInvariant());
                    value = m.Success ? m.Groups[1].Value.Replace(" ", "") : null;
                }
                else
                {
                    value = raw.Replace(":", "").Trim();
                    if (Arabic.HasArabic(value)) value = TrailingLatin().Replace(value, "").Trim();
                }
                if (!string.IsNullOrEmpty(value) && value.Length <= 120) found = new Extracted(key, value, l.Page);
            }
            // احتياط للأرقام: صيغة فريدة في المستند كله
            if (found is null && spec.Pattern is not null && key is "crNumber" or "vatNumber")
            {
                var all = lines.SelectMany(l => spec.Pattern.Matches(Arabic.LatinDigits(l.Text)).Select(m => (V: m.Groups[1].Value, l.Page))).ToList();
                if (all.Select(a => a.V).Distinct().Count() == 1) found = new Extracted(key, all[0].V, all[0].Page);
            }
            if (found is not null) fields.Add(found);
        }
        if (kind == "address") AddressFallbacks(lines, fields);
        if (kind == "cr")
            foreach (var l in lines)
            {
                var lf = Arabic.Fold(l.Text);
                if (StatusLabels.FirstOrDefault(lf.Contains) is { } st && AfterLabel(l.Text, st) is { } v)
                    fields.Add(new Extracted("crStatus", Regex.IsMatch(v, "نشط|ساري") ? "active" : Regex.IsMatch(v, "موقوف|معلق") ? "suspended" : Regex.IsMatch(v, "منته|مشطوب") ? "expired" : v, l.Page));
                if (!Suspicious.IsMatch(lf) && ManagerLabels.FirstOrDefault(x => lf.StartsWith(x) || lf.Contains(x + ":") || lf.EndsWith(" " + x + ":") || lf.EndsWith(" " + x)) is { } ml && AfterLabel(l.Text, ml) is { } mv)
                    managers.AddRange(mv.Split('،', ',').Select(s => s.Trim()).Where(s => s.Length is > 3 and < 60));
            }
        return new Extraction(kind, fields, managers, flags);
    }

    static void AddressFallbacks(List<TextLine> lines, List<Extracted> fields)
    {
        bool Has(string k) => fields.Any(f => f.Key == k);
        var clean = lines.Where(l => !Suspicious.IsMatch(Arabic.Fold(l.Text))).ToList();
        var sc = clean.SelectMany(l => ShortCode().Matches(Arabic.LatinDigits(l.Text).ToUpperInvariant()).Select(m => (V: m.Groups[1].Value + m.Groups[2].Value, l.Page))).ToList();
        if (!Has("addrShortCode") && sc.Select(x => x.V).Distinct().Count() == 1) fields.Add(new Extracted("addrShortCode", sc[0].V, sc[0].Page, true));
        foreach (var l in clean)
        {
            var m = OneLine().Match(Arabic.Clean(Arabic.LatinDigits(l.Text)));
            if (!m.Success) continue;
            void Add(string k, Group g) { if (!Has(k) && g.Success) fields.Add(new Extracted(k, g.Value.Trim(), l.Page, true)); }
            Add("addrBuildingNo", m.Groups[1]); Add("addrStreet", m.Groups[2]); Add("addrDistrict", m.Groups[3]); Add("addrCity", m.Groups[4]); Add("addrPostalCode", m.Groups[5]); Add("addrAdditionalNo", m.Groups[6]);
            break;
        }
        // قيم عناوين العنوان الوطني مكتوبة أحيانًا بعد كل العناوين (قراءة ضوئية لجدول): نربطها بالترتيب
        var labelOrder = new[] { "companyName", "addrShortCode", "addrBuildingNo", "addrStreet", "addrDistrict", "addrCity", "addrPostalCode", "addrAdditionalNo" };
        var labelIdx = clean.Select((l, i) => (l, i)).Where(x => IsLabelOnly(x.l.Text)).ToList();
        if (labelIdx.Count >= 5 && labelIdx.Zip(labelIdx.Skip(1)).All(p => p.Second.i - p.First.i == 1))
        {
            var values = clean.Skip(labelIdx[^1].i + 1).Where(x => !IsLabelLine(x.Text)).ToList();
            var order = labelIdx.Select(x => LabelKey(x.l.Text)).ToList();
            for (var k = 0; k < Math.Min(order.Count, values.Count); k++)
                if (order[k] is { } key && !Has(key))
                {
                    var v = Arabic.Clean(Arabic.LatinDigits(values[k].Text));
                    if (Specs.TryGetValue(key, out var sp) && sp.Pattern is not null) { var mm = sp.Pattern.Match(v.ToUpperInvariant()); if (!mm.Success) continue; v = mm.Groups[1].Value.Replace(" ", ""); }
                    fields.Add(new Extracted(key, v, values[k].Page, true));
                }
        }
        _ = labelOrder;
    }
    static string? LabelKey(string text)
    {
        var f = Strip(text);
        return Specs.Where(s => s.Value.Labels.Any(lb => lb == f)).Select(s => s.Key).FirstOrDefault();
    }

    [GeneratedRegex(@"(\s+[A-Za-z][A-Za-z./]*)+\s*$")] private static partial Regex TrailingLatin();
    [GeneratedRegex(@"\b([A-Z]{4})\s?(\d{4})\b")] private static partial Regex ShortCode();
    [GeneratedRegex(@"(?:^|[^\d])(\d{4})\s+([^\d،,\-–]{2,40}?)\s*[،,\-–]\s*([^\d،,\-–]{2,30}?)\s*[،,\-–]?\s*([^\d،,\-–]{2,25}?)\s+(\d{5})(?:\s*[-–]\s*(\d{4}))?")] private static partial Regex OneLine();
}
