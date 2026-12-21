using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace ToolingRegister.Domain;

/// <summary>One worksheet as a grid of cell values: string, double, DateTime or null.</summary>
public sealed record XlsxSheet(string Name, bool Hidden, IReadOnlyList<object?[]> Rows);

/// <summary>
/// Minimal .xlsx reader (zip + XML, no third-party package). Reads cell values only:
/// shared/inline strings, numbers, booleans and dates (numbers with a date format). Formulas give their cached value.
/// </summary>
public static partial class XlsxReader
{
    static readonly XNamespace S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    static readonly XNamespace R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    static readonly XNamespace Pr = "http://schemas.openxmlformats.org/package/2006/relationships";

    /// <param name="maxCols">Columns to read per row. Some sheets have thousands of empty formatted columns.</param>
    public static List<XlsxSheet> Read(Stream stream, int maxCols = 20)
    {
        using var zip = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: true);
        var shared = ReadSharedStrings(zip);
        var dateStyles = ReadDateStyles(zip);

        var wb = Load(zip, "xl/workbook.xml") ?? throw new InvalidDataException("Not an Excel workbook (xl/workbook.xml missing).");
        var rels = Load(zip, "xl/_rels/workbook.xml.rels");
        var targets = rels?.Root?.Elements(Pr + "Relationship")
            .ToDictionary(r => (string)r.Attribute("Id")!, r => (string)r.Attribute("Target")!) ?? new();

        var sheets = new List<XlsxSheet>();
        foreach (var sh in wb.Root!.Element(S + "sheets")?.Elements(S + "sheet") ?? [])
        {
            var name = (string?)sh.Attribute("name") ?? "Sheet";
            var hidden = ((string?)sh.Attribute("state") ?? "visible") != "visible";
            var rid = (string?)sh.Attribute(R + "id");
            if (rid is null || !targets.TryGetValue(rid, out var target)) continue;
            var path = target.StartsWith('/') ? target.TrimStart('/') : "xl/" + target;
            sheets.Add(new XlsxSheet(name, hidden, ReadSheet(zip, path, shared, dateStyles, maxCols)));
        }
        return sheets;
    }

    static XDocument? Load(ZipArchive zip, string path)
    {
        var e = zip.GetEntry(path) ?? zip.Entries.FirstOrDefault(x => string.Equals(x.FullName, path, StringComparison.OrdinalIgnoreCase));
        if (e is null) return null;
        using var s = e.Open();
        return XDocument.Load(s);
    }

    static List<string> ReadSharedStrings(ZipArchive zip)
    {
        var doc = Load(zip, "xl/sharedStrings.xml");
        if (doc is null) return [];
        // rich text: concatenate every <t>, skipping phonetic runs
        return doc.Root!.Elements(S + "si")
            .Select(si => string.Concat(si.Descendants(S + "t").Where(t => t.Parent?.Name != S + "rPh").Select(t => t.Value)))
            .ToList();
    }

    /// <summary>Indexes of cell styles (cellXfs) whose number format is a date/time.</summary>
    static HashSet<int> ReadDateStyles(ZipArchive zip)
    {
        var set = new HashSet<int>();
        var doc = Load(zip, "xl/styles.xml");
        if (doc is null) return set;
        var custom = doc.Root!.Element(S + "numFmts")?.Elements(S + "numFmt")
            .ToDictionary(n => (int)n.Attribute("numFmtId")!, n => (string?)n.Attribute("formatCode") ?? "") ?? new();
        var xfs = doc.Root.Element(S + "cellXfs")?.Elements(S + "xf").ToList() ?? [];
        for (var i = 0; i < xfs.Count; i++)
        {
            var id = (int?)xfs[i].Attribute("numFmtId") ?? 0;
            if (IsDateFormat(id, custom.GetValueOrDefault(id))) set.Add(i);
        }
        return set;
    }

    internal static bool IsDateFormat(int id, string? code)
    {
        if (id is >= 14 and <= 22 or >= 45 and <= 47 or >= 27 and <= 36 or >= 50 and <= 58) return true;
        if (string.IsNullOrEmpty(code)) return false;
        // strip quoted text, escaped chars and [..] sections (colours, elapsed time, locale) before looking for d/m/y/h/s
        var c = QuotedOrBracketed().Replace(code, "");
        return DateTokens().IsMatch(c);
    }

    [GeneratedRegex("\"[^\"]*\"|\\\\.|\\[[^\\]]*\\]|_.|\\*.")]
    private static partial Regex QuotedOrBracketed();
    [GeneratedRegex("[dmyhs]", RegexOptions.IgnoreCase)]
    private static partial Regex DateTokens();

    static List<object?[]> ReadSheet(ZipArchive zip, string path, List<string> shared, HashSet<int> dateStyles, int maxCols)
    {
        var rows = new List<object?[]>();
        var entry = zip.GetEntry(path);
        if (entry is null) return rows;
        using var s = entry.Open();
        using var xr = XmlReader.Create(s, new XmlReaderSettings { IgnoreWhitespace = true });

        object?[]? row = null;
        var rowNum = 0;
        while (xr.Read())
        {
            if (xr.NodeType != XmlNodeType.Element) continue;
            if (xr.LocalName == "row")
            {
                var r = xr.GetAttribute("r");
                var n = r is null ? rowNum + 1 : int.Parse(r, CultureInfo.InvariantCulture);
                while (rows.Count < n - 1) rows.Add(new object?[maxCols]); // keep row numbers aligned with Excel
                row = new object?[maxCols];
                rows.Add(row);
                rowNum = n;
                if (xr.IsEmptyElement) row = null;
            }
            else if (xr.LocalName == "c" && row is not null)
            {
                var col = ColumnIndex(xr.GetAttribute("r"));
                var type = xr.GetAttribute("t");
                var style = int.TryParse(xr.GetAttribute("s"), out var st) ? st : 0;
                var cell = XElement.Load(xr.ReadSubtree());
                if (col < 0 || col >= maxCols) continue;
                row[col] = CellValue(cell, type, style, shared, dateStyles);
            }
        }
        return rows;
    }

    static object? CellValue(XElement c, string? type, int style, List<string> shared, HashSet<int> dateStyles)
    {
        var v = c.Element(S + "v")?.Value;
        switch (type)
        {
            case "s":
                return int.TryParse(v, out var i) && i >= 0 && i < shared.Count ? shared[i] : null;
            case "inlineStr":
                return string.Concat(c.Descendants(S + "t").Select(t => t.Value));
            case "str":
                return v;
            case "b":
                return v == "1" ? "true" : "false"; // as JavaScript would write it
            case "e":
                return v; // #VALUE!, #REF! … cleaned out by the parser
            case "d":
                return DateTime.TryParse(v, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out var dt) ? dt : v;
            default:
                if (v is null) return null;
                if (!double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out var d)) return v;
                return dateStyles.Contains(style) ? new ExcelDate(d) : d;
        }
    }

    /// <summary>"AB12" → 27. Returns -1 for a missing reference.</summary>
    internal static int ColumnIndex(string? cellRef)
    {
        if (string.IsNullOrEmpty(cellRef)) return -1;
        var n = 0;
        foreach (var ch in cellRef)
        {
            if (ch is >= 'A' and <= 'Z') n = n * 26 + (ch - 'A' + 1);
            else if (ch is >= 'a' and <= 'z') n = n * 26 + (ch - 'a' + 1);
            else break;
        }
        return n - 1;
    }
}

/// <summary>A number stored in a date-formatted cell. Keeps the serial so small numbers (a bay "3") can be recovered.</summary>
public readonly record struct ExcelDate(double Serial)
{
    /// <summary>Calendar date (1900 date system). Serials below 61 fall before Excel's fake 29/02/1900.</summary>
    public DateOnly Date => DateOnly.FromDateTime(Serial < 61 ? new DateTime(1899, 12, 31).AddDays(Math.Floor(Serial)) : DateTime.FromOADate(Math.Floor(Serial)));
}

/// <summary>Minimal .xlsx writer: one sheet, header row, strings/numbers/dates, column widths, frozen header.</summary>
public static class XlsxWriter
{
    public static byte[] Write(string sheetName, IReadOnlyList<string> headers, IEnumerable<object?[]> rows, IReadOnlyList<double>? widths = null)
    {
        sheetName = SafeSheetName(sheetName);
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
        {
            Add(zip, "[Content_Types].xml", """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                <Default Extension="xml" ContentType="application/xml"/>
                <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
                <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
                <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
                </Types>
                """);
            Add(zip, "_rels/.rels", """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
                </Relationships>
                """);
            Add(zip, "xl/workbook.xml", $"""
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
                <sheets><sheet name="{Esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets>
                </workbook>
                """);
            Add(zip, "xl/_rels/workbook.xml.rels", """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
                <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
                </Relationships>
                """);
            // style 0 normal, 1 bold header, 2 dd/mm/yyyy
            Add(zip, "xl/styles.xml", """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
                <numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts>
                <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
                <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
                <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
                <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
                <cellXfs count="3">
                <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
                <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
                <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
                </cellXfs>
                <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
                </styleSheet>
                """);

            var sb = new StringBuilder();
            sb.Append("""<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">""");
            sb.Append("""<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>""");
            if (widths is { Count: > 0 })
            {
                sb.Append("<cols>");
                for (var i = 0; i < widths.Count; i++)
                    sb.Append(CultureInfo.InvariantCulture, $"""<col min="{i + 1}" max="{i + 1}" width="{widths[i]}" customWidth="1"/>""");
                sb.Append("</cols>");
            }
            sb.Append("<sheetData>");
            var r = 1;
            WriteRow(sb, r++, headers.Cast<object?>().ToArray(), header: true);
            foreach (var row in rows) WriteRow(sb, r++, row, header: false);
            sb.Append("</sheetData></worksheet>");
            Add(zip, "xl/worksheets/sheet1.xml", sb.ToString());
        }
        return ms.ToArray();
    }

    static void WriteRow(StringBuilder sb, int r, object?[] cells, bool header)
    {
        sb.Append(CultureInfo.InvariantCulture, $"<row r=\"{r}\">");
        for (var c = 0; c < cells.Length; c++)
        {
            var refName = ColName(c) + r.ToString(CultureInfo.InvariantCulture);
            switch (cells[c])
            {
                case null: break;
                case DateOnly d:
                    sb.Append(CultureInfo.InvariantCulture, $"<c r=\"{refName}\" s=\"2\"><v>{d.ToDateTime(TimeOnly.MinValue).ToOADate()}</v></c>");
                    break;
                case decimal or double or int or long or float:
                    sb.Append(CultureInfo.InvariantCulture, $"<c r=\"{refName}\"><v>{Convert.ToString(cells[c], CultureInfo.InvariantCulture)}</v></c>");
                    break;
                default:
                    var s = cells[c]!.ToString() ?? "";
                    if (s.Length == 0) break;
                    sb.Append($"<c r=\"{refName}\" t=\"inlineStr\"{(header ? " s=\"1\"" : "")}><is><t xml:space=\"preserve\">{Esc(s)}</t></is></c>");
                    break;
            }
        }
        sb.Append("</row>");
    }

    static string ColName(int i)
    {
        var s = "";
        for (i++; i > 0; i = (i - 1) / 26) s = (char)('A' + (i - 1) % 26) + s;
        return s;
    }

    static string Esc(string s) => new string(s.Where(XmlConvert.IsXmlChar).ToArray())
        .Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;");

    public static string SafeSheetName(string name)
    {
        var n = Regex.Replace(name, @"[\\/?*\[\]:]", " ").Trim();
        if (n.Length == 0) n = "Sheet1";
        return n.Length > 31 ? n[..31] : n;
    }

    static void Add(ZipArchive zip, string path, string content)
    {
        var e = zip.CreateEntry(path, CompressionLevel.Fastest);
        using var w = new StreamWriter(e.Open(), new UTF8Encoding(false));
        w.Write(content.Trim());
    }
}
