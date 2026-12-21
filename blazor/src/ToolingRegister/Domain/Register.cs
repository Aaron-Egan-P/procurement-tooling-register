using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace ToolingRegister.Domain;

public static class ToolStatuses
{
    public const string InService = "In service";
    public static readonly IReadOnlyList<string> All = [InService, "Repair / warranty", "Lost / stolen", "Written off", "Consumable"];

    /// <summary>CSS class for the coloured status dot, e.g. "st-repair-warranty".</summary>
    public static string CssClass(string? status) =>
        "st-" + Regex.Replace((status ?? "").ToLowerInvariant(), "[^a-z]+", "-").Trim('-');
}

public static class Roles
{
    public const string Procurement = "procurement"; // full access
    public const string Foreman = "foreman";         // add tools, change bay + status
    public static readonly IReadOnlyList<string> All = [Procurement, Foreman];

    /// <summary>Fields a foreman may change on an existing tool.</summary>
    public static readonly IReadOnlySet<string> ForemanEditable = new HashSet<string> { "bay", "status" };

    public static string Label(string? role) => role switch
    {
        Procurement => "Procurement",
        Foreman => "Foreman",
        _ => "Read only",
    };
}

/// <summary>A bay section on a location page.</summary>
public sealed record BayInfo(string Key, string Label, string Raw);

public static partial class Bays
{
    /// <summary>
    /// Normalises bay text so "1", "#1", "Bay 1" and "BAY No. 1" share a section ("Bay 1"), and "S/V" becomes
    /// "Service vehicles". Keys sort numbered bays first, then service vehicles, then the rest, then "No bay".
    /// </summary>
    public static BayInfo Info(string? bay)
    {
        var s = (bay ?? "").Trim();
        if (s.Length == 0) return new("9|", "No bay", "");
        var m = Numbered().Match(s);
        if (m.Success)
        {
            var n = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            return new("0|" + n.ToString("D4", CultureInfo.InvariantCulture), "Bay " + n.ToString(CultureInfo.InvariantCulture), s);
        }
        if (ServiceVehicle().IsMatch(s)) return new("1|SV", "Service vehicles", s);
        return new("2|" + s.ToUpperInvariant(), s, s);
    }

    public static List<(BayInfo Bay, List<T> Rows)> GroupBy<T>(IEnumerable<T> rows, Func<T, string?> bayOf)
    {
        var map = new Dictionary<string, (BayInfo Bay, List<T> Rows)>();
        foreach (var r in rows)
        {
            var b = Info(bayOf(r));
            if (!map.TryGetValue(b.Key, out var g)) map[b.Key] = g = (b, new List<T>());
            g.Rows.Add(r);
        }
        return map.Values.OrderBy(g => g.Bay.Key, NaturalComparer.Instance).ToList();
    }

    [GeneratedRegex(@"^(?:bay\s*(?:no\.?)?\s*)?#?\s*(\d+)$", RegexOptions.IgnoreCase)] private static partial Regex Numbered();
    [GeneratedRegex(@"^s\s*/\s*v$", RegexOptions.IgnoreCase)] private static partial Regex ServiceVehicle();
}

/// <summary>String order with digit runs compared as numbers ("Bay 2" before "Bay 10").</summary>
public sealed partial class NaturalComparer : IComparer<string>
{
    public static readonly NaturalComparer Instance = new();
    public int Compare(string? x, string? y)
    {
        var a = Parts().Matches(x ?? ""); var b = Parts().Matches(y ?? "");
        for (var i = 0; i < Math.Min(a.Count, b.Count); i++)
        {
            string p = a[i].Value, q = b[i].Value;
            int c;
            if (char.IsDigit(p[0]) && char.IsDigit(q[0]))
            {
                c = decimal.Parse(p, CultureInfo.InvariantCulture).CompareTo(decimal.Parse(q, CultureInfo.InvariantCulture));
                if (c == 0) c = p.Length.CompareTo(q.Length);
            }
            else c = string.Compare(p, q, StringComparison.OrdinalIgnoreCase);
            if (c != 0) return c;
        }
        return a.Count.CompareTo(b.Count);
    }
    [GeneratedRegex(@"\d+|\D+")] private static partial Regex Parts();
}

public static class Fingerprint
{
    /// <summary>
    /// SHA-1 of the row's identifying fields, used to skip rows that were already imported.
    /// Identical to the Cloudflare Worker's fingerprint, so data copied across keeps de-duplicating.
    /// </summary>
    public static string Of(string site, DateOnly? purchaseDate, string? dateRaw, string? orderNo, decimal? qty, string description,
        string? bay, string? assignedTo, string? vendor, string? docket, string? serial)
    {
        var parts = new[]
        {
            site,
            purchaseDate?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? (string.IsNullOrEmpty(dateRaw) ? null : dateRaw),
            orderNo,
            qty is { } q ? RegisterParser.NumberText((double)q) : null,
            description, bay, assignedTo, vendor, docket, serial,
        };
        var key = string.Join("|", parts.Select(x => (x ?? "").Trim().ToUpperInvariant()));
        return Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(key))).ToLowerInvariant();
    }
}

public static partial class Serials
{
    /// <summary>Text people type when there's no serial.</summary>
    public static bool IsMissing(string? serial) => string.IsNullOrWhiteSpace(serial) || NoSerial().IsMatch(serial.Trim());

    /// <summary>Letters that look like digits: O/0, I/1, L/1, S/5, B/8, Z/2.</summary>
    public static bool IsLookalike(char c) => "OILSBZoilsbz".Contains(c);

    /// <summary>Compare serials ignoring spaces and case.</summary>
    public static string Normalise(string? serial) => Regex.Replace(serial ?? "", @"\s+", "").ToUpperInvariant();

    [GeneratedRegex(@"^(n/?a|n/?r|nil|none|not required|tba|t\.b\.a\.?|-+)$", RegexOptions.IgnoreCase)] private static partial Regex NoSerial();
}

/// <summary>
/// PBKDF2-SHA256 password hashes in the same text format as the Cloudflare Worker
/// ("pbkdf2$iterations$salt$hash", base64), so logins can be copied across and keep working.
/// </summary>
public static class Passwords
{
    public const int DefaultIterations = 100_000;

    public static string Hash(string password, int iterations = DefaultIterations)
    {
        var salt = RandomNumberGenerator.GetBytes(16);
        var hash = Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA256, 32);
        return $"pbkdf2${iterations}${Convert.ToBase64String(salt)}${Convert.ToBase64String(hash)}";
    }

    public static bool Verify(string password, string? stored)
    {
        var p = (stored ?? "").Split('$');
        if (p.Length != 4 || p[0] != "pbkdf2" || !int.TryParse(p[1], out var it) || it < 1) return false;
        try
        {
            var salt = Convert.FromBase64String(p[2]);
            var want = Convert.FromBase64String(p[3]);
            var got = Rfc2898DeriveBytes.Pbkdf2(password, salt, it, HashAlgorithmName.SHA256, want.Length);
            return CryptographicOperations.FixedTimeEquals(got, want);
        }
        catch (FormatException) { return false; }
    }

    public static string? Problem(string? pw) => pw switch
    {
        null or { Length: < 8 } => "Password must be at least 8 characters",
        { Length: > 200 } => "Password is too long",
        _ => null,
    };
}

public static class Format
{
    static readonly CultureInfo Au = CultureInfo.GetCultureInfo("en-AU");

    public static string Date(DateOnly? d) => d?.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture) ?? "";

    /// <summary>Tool date: the purchase date, or the original text if it wasn't a clean date.</summary>
    public static string ToolDate(DateOnly? d, string? raw) => d is null ? raw ?? "" : Date(d);

    public static string When(DateTimeOffset? t) => t is null ? "" : t.Value.ToLocalTime().ToString("dd MMM yyyy, h:mm tt", Au);

    public static string Number(decimal? n) => n is null ? "" : n.Value.ToString("0.##", CultureInfo.InvariantCulture);

    public static string Plural(int n, string one, string? many = null) => $"{n} {(n == 1 ? one : many ?? one + "s")}";
}
