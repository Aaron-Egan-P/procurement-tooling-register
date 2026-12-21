using ToolingRegister.Data;
using ToolingRegister.Domain;
using ToolingRegister.Services;

namespace ToolingRegister.Tests;

public class BayTests
{
    [Theory]
    [InlineData("1", "Bay 1")]
    [InlineData("#1", "Bay 1")]
    [InlineData("Bay 1", "Bay 1")]
    [InlineData("BAY No. 12", "Bay 12")]
    [InlineData("S/V", "Service vehicles")]
    [InlineData("s / v", "Service vehicles")]
    [InlineData("WKSHP", "WKSHP")]
    [InlineData("", "No bay")]
    [InlineData(null, "No bay")]
    public void Normalises_bay_names(string? bay, string label) => Assert.Equal(label, Bays.Info(bay).Label);

    [Fact]
    public void Orders_numbered_bays_then_service_vehicles_then_others_then_no_bay()
    {
        var bays = new string?[] { null, "WKSHP", "#10", "S/V", "2", "Bay 1", "F/OUT" };
        var order = Bays.GroupBy(bays, b => b).Select(g => g.Bay.Label).ToArray();
        Assert.Equal(["Bay 1", "Bay 2", "Bay 10", "Service vehicles", "F/OUT", "WKSHP", "No bay"], order);
    }
}

public class FingerprintTests
{
    // Values produced by the Cloudflare Worker's fingerprint (SHA-1 of the joined fields) for the same rows.
    [Fact]
    public void Matches_the_cloudflare_version()
    {
        Assert.Equal("5cf6d856241015e98270f10e50fd044b03beb3cd", Fingerprint.Of("Cavan S.A", new DateOnly(2025, 11, 21), null, "08833D", 1m,
            "MILWAUKEE 12V REDLITHIUM 3.0AH COMPACT BATTERY", "#1", "WORKSHOP", "Total Tools", "582056", "4932 4513 88"));
        Assert.Equal("c9b3837e309288c2969d2c8819c55b33efd3a42e", Fingerprint.Of("Woombye", null, "ster -", null, 2.5m,
            "Spanner set", null, null, null, null, null));
    }
}

public class PasswordTests
{
    [Fact]
    public void Hash_round_trips()
    {
        var h = Passwords.Hash("correct horse", 10_000);
        Assert.StartsWith("pbkdf2$10000$", h);
        Assert.True(Passwords.Verify("correct horse", h));
        Assert.False(Passwords.Verify("wrong", h));
    }

    [Fact]
    public void Verifies_a_hash_made_by_the_cloudflare_version()
    {
        const string fromWorker = "pbkdf2$100000$ABEiM0RVZneImaq7zN3u/w==$umGCViBGdu25Ilh0rwtLMy3LgeunGkO1M5rvYAVVhEY=";
        Assert.True(Passwords.Verify("password123", fromWorker));
        Assert.False(Passwords.Verify("password124", fromWorker));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("garbage")]
    [InlineData("pbkdf2$x$y$z")]
    public void Rejects_bad_stored_values(string? stored) => Assert.False(Passwords.Verify("password123", stored));
}

public class SerialTests
{
    [Theory]
    [InlineData(null, true)]
    [InlineData("  ", true)]
    [InlineData("N/A", true)]
    [InlineData("n/r", true)]
    [InlineData("NOT REQUIRED", true)]
    [InlineData("--", true)]
    [InlineData("4932 4513 88", false)]
    public void Spots_missing_serials(string? serial, bool missing) => Assert.Equal(missing, Serials.IsMissing(serial));

    [Fact]
    public void Lookalikes_are_letters_only() =>
        Assert.Equal("OIB", string.Concat("4697 O8 0012I5 B2026".Where(Serials.IsLookalike)));

    [Fact]
    public void Normalise_ignores_spaces_and_case() => Assert.Equal(Serials.Normalise("5223 19 008892 a2024"), Serials.Normalise("522319008892A2024"));
}

public class FilterTests
{
    static readonly List<Tool> Rows =
    [
        new() { Id = 1, Description = "MILWAUKEE HAMMER DRILL", AssignedTo = "FRANK.E", Status = "In service" },
        new() { Id = 2, Description = "BOSCH GRINDER", Serial = "BG5-001", Status = "Repair / warranty" },
    ];

    [Fact]
    public void Every_word_must_match_somewhere() =>
        Assert.Equal([1], ToolService.Filter(Rows, "hammer frank", null).Select(t => t.Id));

    [Fact]
    public void Status_filter() => Assert.Equal([2], ToolService.Filter(Rows, null, "Repair / warranty").Select(t => t.Id));

    [Fact]
    public void Actor_location_limits()
    {
        var foreman = new Actor(2, "frank", null, Roles.Foreman, ["Cavan S.A"]);
        Assert.True(foreman.CanWorkAt("cavan s.a"));
        Assert.False(foreman.CanWorkAt("Woombye"));
        Assert.True((foreman with { Sites = [] }).CanWorkAt("Woombye"));
        Assert.False(Actor.Anonymous.CanAdd);
    }
}

public class XlsxTests
{
    [Fact]
    public void Writer_output_reads_back()
    {
        var bytes = XlsxWriter.Write("Cavan S.A", ["Location", "Date", "Qty", "Description"],
            [["Cavan S.A", new DateOnly(2025, 11, 21), 2m, "Drill & <bits>"], ["Woombye", "ster -", null, "Spanner"]]);
        using var ms = new MemoryStream(bytes);
        var sheet = Assert.Single(XlsxReader.Read(ms));
        Assert.Equal("Cavan S.A", sheet.Name);
        Assert.Equal("Description", sheet.Rows[0][3]);
        Assert.Equal(new DateOnly(2025, 11, 21), Assert.IsType<ExcelDate>(sheet.Rows[1][1]).Date);
        Assert.Equal(2d, sheet.Rows[1][2]);
        Assert.Equal("Drill & <bits>", sheet.Rows[1][3]);
        Assert.Equal("ster -", sheet.Rows[2][1]);
        Assert.Null(sheet.Rows[2][2]);
    }

    [Theory]
    [InlineData(14, null, true)]
    [InlineData(0, null, false)]
    [InlineData(164, "dd/mm/yyyy", true)]
    [InlineData(165, "0.00", false)]
    [InlineData(166, "\"Bay \"0", false)]
    [InlineData(167, "[Red]0.00", false)]
    public void Spots_date_formats(int id, string? code, bool isDate) => Assert.Equal(isDate, XlsxReader.IsDateFormat(id, code));

    [Theory]
    [InlineData("A1", 0)]
    [InlineData("J12", 9)]
    [InlineData("AB3", 27)]
    public void Column_letters(string cell, int index) => Assert.Equal(index, XlsxReader.ColumnIndex(cell));

    [Fact]
    public void Sheet_names_are_made_safe() => Assert.Equal("Cavan S A  2025", XlsxWriter.SafeSheetName("Cavan S/A [2025]"));
}
