using System.Text;
using System.Text.RegularExpressions;

namespace Miftah.Api.Infra;

public static partial class Arabic
{
    /// <summary>أرقام عربية/فارسية ← لاتينية</summary>
    public static string LatinDigits(string s)
    {
        var sb = new StringBuilder(s.Length);
        foreach (var c in s)
            sb.Append(c is >= '٠' and <= '٩' ? (char)('0' + (c - '٠')) : c is >= '۰' and <= '۹' ? (char)('0' + (c - '۰')) : c);
        return sb.ToString();
    }
    public static string ArabicDigits(object v) => new(v.ToString()!.Select(c => char.IsAsciiDigit(c) ? (char)('٠' + (c - '0')) : c).ToArray());

    /// <summary>إزالة علامات الاتجاه والتطويل والتشكيل وتوحيد المسافات</summary>
    public static string Clean(string s)
    {
        s = s.Normalize(NormalizationForm.FormKC);
        s = DirMarks().Replace(s, "");
        s = s.Replace("ـ", "");
        s = Harakat().Replace(s, "");
        return Spaces().Replace(s, " ").Trim();
    }
    /// <summary>صيغة مقارنة مرنة: توحيد الهمزات والتاء المربوطة والياء</summary>
    public static string Fold(string s)
    {
        var t = Clean(LatinDigits(s));
        var sb = new StringBuilder(t.Length);
        foreach (var c in t)
            sb.Append(c switch { 'أ' or 'إ' or 'آ' or 'ٱ' => 'ا', 'ة' => 'ه', 'ى' => 'ي', 'ؤ' => 'و', 'ئ' => 'ي', _ => char.ToLowerInvariant(c) });
        return sb.ToString();
    }
    public static bool HasArabic(string s) => s.Any(c => c is >= '؀' and <= 'ۿ');

    [GeneratedRegex("[‎‏‪-‮⁦-⁩؜﻿]")] private static partial Regex DirMarks();
    [GeneratedRegex("[ً-ْ]")] private static partial Regex Harakat();
    [GeneratedRegex("[ \t ]+")] private static partial Regex Spaces();
}
