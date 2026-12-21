using System.Globalization;
using System.Text.RegularExpressions;

namespace ToolingRegister.Domain;

/// <summary>One tool line read from the Excel register.</summary>
public sealed record ParsedRow
{
    public DateOnly? PurchaseDate { get; init; }
    public string? DateRaw { get; init; }
    public string? OrderNo { get; init; }
    public decimal? Qty { get; init; }
    public string Description { get; init; } = "";
    public string? Bay { get; init; }
    public string? AssignedTo { get; init; }
    public string? Vendor { get; init; }
    public string? Docket { get; init; }
    public string? Serial { get; init; }
    public string? Notes { get; init; }
    public string? Section { get; init; }
    public int SourceRow { get; init; }
}

public sealed record ParsedSheet(string Sheet, bool Hidden, IReadOnlyList<ParsedRow> Rows, int HeaderRows, int Skipped);

/// <summary>
/// Turns the old Tool_Register workbook into register rows. Same rules as public/js/parse.js in the Cloudflare version:
/// each sheet is a location; header rows are found anywhere (sections repeat them); "DESCRIPTION - XYZ" headers
/// become a section tag; rows with only a bay / name carry down; unheaded columns go to notes.
/// </summary>
public static partial class RegisterParser
{
    public const int MaxCols = 20;

    static readonly (Regex Re, string Field)[] HeaderRules =
    [
        (new Regex("^DATE"), "date"),
        (new Regex("^ORDER"), "order_no"),
        (new Regex("^(QNTY|QTY|QUANTITY)"), "qty"),
        (new Regex("^DESCRIPTION"), "description"),
        (new Regex("^(BAY|LOCATION)"), "bay"),
        (new Regex("^(EMPLOYEE|NAME|DEPARTMENT|ASSIGNED)"), "assigned_to"),
        (new Regex("^VENDOR|SUPPLIER"), "vendor"),
        (new Regex("DOCKET|DCKT"), "docket"),
        (new Regex("SERIAL|ENGRAVED|ENGRVD"), "serial"),
        (new Regex("^(NOTES?|COMMENTS?|STATUS)"), "notes"),
    ];

    public static List<ParsedSheet> ParseWorkbook(Stream xlsx)
        => XlsxReader.Read(xlsx, MaxCols).Select(s => ParseSheet(s.Name, s.Hidden, s.Rows)).ToList();

    public static ParsedSheet ParseSheet(string sheetName, bool hidden, IReadOnlyList<object?[]> grid)
    {
        Dictionary<int, string>? map = null; // column -> field
        string? section = null, carryBay = null, carryWho = null;
        int headerRows = 0, skipped = 0;
        var rows = new List<ParsedRow>();

        for (var idx = 0; idx < grid.Count; idx++)
        {
            var row = grid[idx].Take(MaxCols).Select(Clean).ToArray();
            if (row.All(v => v is null)) continue;

            if (IsHeaderRow(row))
            {
                var prev = map ?? new();
                map = new();
                section = null;
                carryBay = carryWho = null;
                for (var i = 0; i < row.Length; i++)
                {
                    var f = HeaderField(row[i]);
                    if (f is not null)
                    {
                        map[i] = f;
                        if (f == "description")
                        {
                            var m = SectionHeader().Match(NormHeader(row[i]));
                            if (m.Success && !IncPrefix().IsMatch(m.Groups[1].Value))
                                section = SectionPrefix().Replace(Convert.ToString(row[i], CultureInfo.InvariantCulture)!, "").Trim();
                        }
                    }
                    else if (row[i] is not null && prev.TryGetValue(i, out var pf) && pf != "description")
                    {
                        map[i] = pf; // unrecognised header text in a column we already know (e.g. a typo)
                    }
                }
                headerRows++;
                continue;
            }
            if (map is null) { skipped++; continue; } // title rows above the first header

            var rec = new Dictionary<string, object>();
            var notes = new List<string?>();
            for (var i = 0; i < row.Length; i++)
            {
                var v = row[i];
                if (v is null) continue;
                if (!map.TryGetValue(i, out var f) || rec.ContainsKey(f)) { notes.Add(Str(v)); continue; }
                rec[f] = v;
            }

            var descVal = rec.GetValueOrDefault("description");
            var desc = Truthy(descVal) ? Str(descVal)!.Trim() : null;
            var qty = ParseQty(rec.GetValueOrDefault("qty"));
            var bayVal = rec.GetValueOrDefault("bay");
            var whoVal = rec.GetValueOrDefault("assigned_to");

            if (string.IsNullOrEmpty(desc))
            {
                // Group label row (e.g. "Bay 1 | Ray Smith"): carry down to the rows below
                if ((Truthy(bayVal) || Truthy(whoVal)) && qty is null)
                {
                    if (Truthy(bayVal)) carryBay = Str(bayVal);
                    if (Truthy(whoVal)) carryWho = Str(whoVal);
                }
                else skipped++;
                continue;
            }

            var (iso, raw) = ParseDate(rec.GetValueOrDefault("date"));
            var allNotes = new[] { Str(rec.GetValueOrDefault("notes")) }.Concat(notes).Where(n => !string.IsNullOrEmpty(n));
            var notesText = string.Join(" | ", allNotes);
            rows.Add(new ParsedRow
            {
                PurchaseDate = iso,
                DateRaw = raw,
                OrderNo = Str(rec.GetValueOrDefault("order_no")),
                Qty = qty,
                Description = desc,
                Bay = Str(bayVal) ?? carryBay,
                AssignedTo = Str(whoVal) ?? carryWho,
                Vendor = Str(rec.GetValueOrDefault("vendor")),
                Docket = Str(rec.GetValueOrDefault("docket")),
                Serial = Str(rec.GetValueOrDefault("serial")),
                Notes = notesText.Length > 0 ? notesText : null,
                Section = section,
                SourceRow = idx + 1,
            });
        }
        return new ParsedSheet(sheetName, hidden, rows, headerRows, skipped);
    }

    // ---------- helpers (match parse.js) ----------

    static object? Clean(object? v)
    {
        switch (v)
        {
            case null: return null;
            case ExcelDate or DateTime or double: return v;
            case decimal m: return (double)m;
            case int i: return (double)i;
        }
        var s = Convert.ToString(v, CultureInfo.InvariantCulture)!.Replace('\u00a0', ' ').Trim();
        s = TrailingApostrophes().Replace(s, "").Trim(); // Excel "force text" apostrophes typed at the end
        return s is "" or "#VALUE!" or "#REF!" or "#N/A" ? null : s;
    }

    static string NormHeader(object? v) => Whitespace().Replace(Convert.ToString(v, CultureInfo.InvariantCulture)?.ToUpperInvariant() ?? "", " ").Trim();

    static string? HeaderField(object? v)
    {
        var t = NormHeader(v);
        if (t.Length == 0) return null;
        foreach (var (re, f) in HeaderRules) if (re.IsMatch(t)) return f;
        return null;
    }

    static bool IsHeaderRow(object?[] row)
    {
        bool desc = false; var other = 0;
        foreach (var c in row)
        {
            var f = HeaderField(c);
            if (f == "description") desc = true;
            else if (f is not null) other++;
        }
        return desc && other >= 1;
    }

    static bool Truthy(object? v) => v switch
    {
        null => false,
        string s => s.Length > 0,
        double d => d != 0 && !double.IsNaN(d),
        _ => true,
    };

    /// <summary>Date cell / text → (date, original text when it wasn't a clean date).</summary>
    public static (DateOnly? Date, string? Raw) ParseDate(object? v)
    {
        switch (v)
        {
            case null: return (null, null);
            case ExcelDate xd: return (xd.Date, null);
            case DateTime dt: return (DateOnly.FromDateTime(dt), null);
            case double n when n > 20000 && n < 80000: return (DateOnly.FromDateTime(DateTime.FromOADate(Math.Round(n))), null);
        }
        var s = Str(v)!.Trim();
        if (s.Length == 0) return (null, null);
        var m = DayMonthYear().Match(s);
        if (m.Success)
        {
            int d = int.Parse(m.Groups[1].Value), mo = int.Parse(m.Groups[2].Value);
            var y = m.Groups[3].Value.Length == 2 ? 2000 + int.Parse(m.Groups[3].Value) : int.Parse(m.Groups[3].Value);
            if (mo is >= 1 and <= 12 && d is >= 1 and <= 31 && TryDate(y, mo, d, out var dd)) return (dd, null);
        }
        m = IsoDate().Match(s);
        if (m.Success && TryDate(int.Parse(m.Groups[1].Value), int.Parse(m.Groups[2].Value), int.Parse(m.Groups[3].Value), out var di)) return (di, null);
        m = MonthYear().Match(s);
        if (m.Success && int.Parse(m.Groups[1].Value) is >= 1 and <= 12 && TryDate(int.Parse(m.Groups[2].Value), int.Parse(m.Groups[1].Value), 1, out var dm))
            return (dm, s);
        return (null, s);
    }

    static bool TryDate(int y, int m, int d, out DateOnly date)
    {
        // JS Date rolls 31/02 over into March; rolling over silently is worse than keeping the text, so reject it
        date = default;
        if (y < 1 || m < 1 || m > 12 || d < 1 || d > DateTime.DaysInMonth(y, m)) return false;
        date = new DateOnly(y, m, d);
        return true;
    }

    static decimal? ParseQty(object? v)
    {
        switch (v)
        {
            case null: return null;
            case double d: return (decimal)d;
            case ExcelDate xd: return (decimal)xd.Serial;
        }
        var m = FirstNumber().Match(Str(v)!);
        return m.Success ? decimal.Parse(m.Value, CultureInfo.InvariantCulture) : null;
    }

    /// <summary>Cell value as text. Small numbers in date-formatted cells (a bay "3" shown as 03/01/1900) come back as the number.</summary>
    internal static string? Str(object? v) => v switch
    {
        null => null,
        ExcelDate xd when Math.Round(xd.Serial) is > 0 and < 1000 => Math.Round(xd.Serial).ToString(CultureInfo.InvariantCulture),
        ExcelDate xd => xd.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        DateTime dt => dt.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        double d => NumberText(d),
        _ => Convert.ToString(v, CultureInfo.InvariantCulture),
    };

    /// <summary>Number as JavaScript's String(n) would write it (no ".0", no exponent below 1e21).</summary>
    internal static string NumberText(double d) =>
        d == Math.Floor(d) && Math.Abs(d) < 1e21 ? d.ToString("0", CultureInfo.InvariantCulture) : d.ToString("R", CultureInfo.InvariantCulture);

    [GeneratedRegex(@"^DESCRIPTION\s*[-–:]\s*(.+)$")] private static partial Regex SectionHeader();
    [GeneratedRegex(@"^INC\b")] private static partial Regex IncPrefix();
    [GeneratedRegex(@"^\s*description\s*[-–:]\s*", RegexOptions.IgnoreCase)] private static partial Regex SectionPrefix();
    [GeneratedRegex("'+$")] private static partial Regex TrailingApostrophes();
    [GeneratedRegex(@"\s+")] private static partial Regex Whitespace();
    [GeneratedRegex(@"^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$")] private static partial Regex DayMonthYear();
    [GeneratedRegex(@"^(\d{4})-(\d{2})-(\d{2})")] private static partial Regex IsoDate();
    [GeneratedRegex(@"^(\d{1,2})[/.\-](\d{4})$")] private static partial Regex MonthYear();
    [GeneratedRegex(@"-?\d+(\.\d+)?")] private static partial Regex FirstNumber();
}
