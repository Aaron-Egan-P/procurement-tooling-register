using ToolingRegister.Domain;

namespace ToolingRegister.Tests;

public class RegisterParserTests
{
    static object?[] R(params object?[] cells) => cells;

    static ParsedSheet Parse(params object?[][] grid) => RegisterParser.ParseSheet("Cavan S.A", false, grid);

    [Fact]
    public void Skips_title_rows_and_reads_rows_under_the_header()
    {
        var s = Parse(
            R("SOUTH AUSTRALIAN PROCUREMENT OFFICE"),
            R("DATE", "ORDER#", "QNTY", "DESCRIPTION", "BAY", "DEPARTMENT", "VENDOR / SUPPLIER", "DELIVERY DOCKET#", "SERIAL NUMBR:"),
            R("03/03/2026'", "09246D'", 2d, "MILWAUKEE M18 IMPACT DRIVER", "#1", "WORKSHOP", "Total Tools", "582056", "4932 4513 88"));

        Assert.Equal(1, s.HeaderRows);
        Assert.Equal(1, s.Skipped);
        var r = Assert.Single(s.Rows);
        Assert.Equal(new DateOnly(2026, 3, 3), r.PurchaseDate);
        Assert.Null(r.DateRaw);
        Assert.Equal("09246D", r.OrderNo); // trailing "force text" apostrophe removed
        Assert.Equal(2m, r.Qty);
        Assert.Equal("#1", r.Bay);
        Assert.Equal("WORKSHOP", r.AssignedTo);
        Assert.Equal("Total Tools", r.Vendor);
        Assert.Equal("582056", r.Docket);
        Assert.Equal("4932 4513 88", r.Serial);
        Assert.Equal(3, r.SourceRow);
    }

    [Fact]
    public void Description_header_with_a_suffix_becomes_the_section()
    {
        var s = Parse(
            R("DATE", "QNTY", "DESCRIPTION - SERVICE VEHICLE - S480-DLK"),
            R(null, 1d, "Jump starter"),
            R("DATE", "QNTY", "DESCRIPTION"),
            R(null, 1d, "Torque wrench"));
        Assert.Equal("SERVICE VEHICLE - S480-DLK", s.Rows[0].Section);
        Assert.Null(s.Rows[1].Section); // a new header resets it
    }

    [Fact]
    public void Group_rows_with_only_a_bay_or_name_carry_down()
    {
        var s = Parse(
            R(" ", "QUANTITY", "DESCRIPTION", "BAY", "EMPLOYEE-NAME"),
            R(null, null, null, "Bay 1", "Ray Smith"),
            R(null, 1d, "Grinder", null, null),
            R(null, 1d, "Drill", "Bay 2", null));
        Assert.Equal(2, s.Rows.Count);
        Assert.Equal(("Bay 1", "Ray Smith"), (s.Rows[0].Bay, s.Rows[0].AssignedTo));
        Assert.Equal(("Bay 2", "Ray Smith"), (s.Rows[1].Bay, s.Rows[1].AssignedTo));
    }

    [Fact]
    public void Columns_without_a_header_go_into_notes()
    {
        var s = Parse(R("DATE", "QNTY", "DESCRIPTION"), R(null, 1d, "Grinder", null, "IN FOR WARRANTY", "13/08/2026"));
        Assert.Equal("IN FOR WARRANTY | 13/08/2026", s.Rows[0].Notes);
    }

    [Fact]
    public void Small_number_in_a_date_formatted_cell_comes_back_as_the_number()
    {
        var s = Parse(R("QNTY", "DESCRIPTION", "BAY"), R(1d, "Bosch 240v", new ExcelDate(3)));
        Assert.Equal("3", s.Rows[0].Bay);
    }

    [Theory]
    [InlineData("21/11/2025", "2025-11-21", null)]
    [InlineData("1.2.24", "2024-02-01", null)]
    [InlineData("2024-07-29", "2024-07-29", null)]
    [InlineData("07/2025", "2025-07-01", "07/2025")]
    [InlineData("ster -", null, "ster -")]
    [InlineData("31/02/2025", null, "31/02/2025")] // not a real date: keep the text
    public void Parses_text_dates_day_first(string text, string? iso, string? raw)
    {
        var (d, r) = RegisterParser.ParseDate(text);
        Assert.Equal(iso, d?.ToString("yyyy-MM-dd"));
        Assert.Equal(raw, r);
    }

    [Fact]
    public void Excel_serial_dates()
    {
        Assert.Equal(new DateOnly(2025, 11, 21), RegisterParser.ParseDate(new ExcelDate(45982)).Date);
        Assert.Equal(new DateOnly(2025, 11, 21), RegisterParser.ParseDate(45982d).Date);
    }

    [Fact]
    public void Numbers_are_written_like_javascript()
    {
        Assert.Equal("1", RegisterParser.NumberText(1));
        Assert.Equal("2.5", RegisterParser.NumberText(2.5));
        Assert.Equal("517140", RegisterParser.NumberText(517140));
    }
}
