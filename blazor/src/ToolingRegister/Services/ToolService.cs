using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using ToolingRegister.Data;
using ToolingRegister.Domain;

namespace ToolingRegister.Services;

public sealed record SiteSummary(string Site, int Count, decimal Qty, int Bays, DateOnly? LastPurchase);

/// <summary>Editable fields of a tool, as entered in the tool dialog.</summary>
public sealed class ToolInput
{
    public string Site { get; set; } = "";
    public DateOnly? PurchaseDate { get; set; }
    public string? DateRaw { get; set; }
    public string? OrderNo { get; set; }
    public decimal? Qty { get; set; }
    public string Description { get; set; } = "";
    public string? Bay { get; set; }
    public string? AssignedTo { get; set; }
    public string? Vendor { get; set; }
    public string? Docket { get; set; }
    public string? Serial { get; set; }
    public string? Notes { get; set; }
    public string? Section { get; set; }
    public string Status { get; set; } = ToolStatuses.InService;

    public static ToolInput From(Tool t) => new()
    {
        Site = t.Site, PurchaseDate = t.PurchaseDate, DateRaw = t.DateRaw, OrderNo = t.OrderNo, Qty = t.Qty,
        Description = t.Description, Bay = t.Bay, AssignedTo = t.AssignedTo, Vendor = t.Vendor, Docket = t.Docket,
        Serial = t.Serial, Notes = t.Notes, Section = t.Section, Status = t.Status,
    };
}

/// <summary>
/// The register. Rules: anyone can read; procurement can do anything; foremen can add tools and change the
/// bay and status of existing ones, only at their own locations if they're limited to some.
/// </summary>
public class ToolService(IDbContextFactory<ToolingDbContext> dbf)
{
    public async Task<List<SiteSummary>> ListSitesAsync(CancellationToken ct = default)
    {
        await using var db = await dbf.CreateDbContextAsync(ct);
        var rows = await db.Tools.AsNoTracking()
            .Select(t => new { t.Site, t.Qty, t.Bay, t.PurchaseDate })
            .ToListAsync(ct);
        return rows.GroupBy(r => r.Site)
            .Select(g => new SiteSummary(
                g.Key, g.Count(), g.Sum(r => r.Qty ?? 0),
                g.Select(r => Bays.Info(r.Bay).Key).Distinct().Count(),
                g.Max(r => r.PurchaseDate)))
            .OrderBy(s => s.Site, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    /// <summary>Tools at one location (or every location), newest purchase first.</summary>
    public async Task<List<Tool>> ListAsync(string? site, CancellationToken ct = default)
    {
        await using var db = await dbf.CreateDbContextAsync(ct);
        var q = db.Tools.AsNoTracking();
        if (site is not null) q = q.Where(t => t.Site == site);
        var list = await q.ToListAsync(ct);
        return Sort(list);
    }

    public static List<Tool> Sort(IEnumerable<Tool> rows) =>
        rows.OrderByDescending(t => t.PurchaseDate ?? DateOnly.MinValue).ThenByDescending(t => t.Id).ToList();

    /// <summary>Every word must appear in one of the text fields (same as the search box in the Cloudflare version).</summary>
    public static IEnumerable<Tool> Filter(IEnumerable<Tool> rows, string? query, string? status)
    {
        if (!string.IsNullOrEmpty(status)) rows = rows.Where(t => t.Status == status);
        var terms = (query ?? "").ToLowerInvariant().Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (terms.Length == 0) return rows;
        return rows.Where(t =>
        {
            var hay = string.Join(' ', t.Description, t.Serial, t.OrderNo, t.Vendor, t.AssignedTo, t.Bay, t.Docket, t.Notes, t.Section,
                t.DateRaw, Format.Date(t.PurchaseDate)).ToLowerInvariant();
            return terms.All(hay.Contains);
        });
    }

    public async Task<Tool?> GetAsync(int id, CancellationToken ct = default)
    {
        await using var db = await dbf.CreateDbContextAsync(ct);
        return await db.Tools.AsNoTracking().FirstOrDefaultAsync(t => t.Id == id, ct);
    }

    /// <summary>Other tools with the same serial (ignoring spaces and case), for the serial check before saving.</summary>
    public async Task<List<Tool>> FindBySerialAsync(string serial, int? excludeId, CancellationToken ct = default)
    {
        var norm = Serials.Normalise(serial);
        if (norm.Length == 0) return [];
        await using var db = await dbf.CreateDbContextAsync(ct);
        // narrow in SQL on the longest run of characters, then compare exactly in memory
        var probe = serial.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries).OrderByDescending(p => p.Length).First().ToUpper();
        var candidates = await db.Tools.AsNoTracking()
            .Where(t => t.Serial != null && t.Serial.ToUpper().Contains(probe))
            .ToListAsync(ct);
        return candidates.Where(t => t.Id != excludeId && Serials.Normalise(t.Serial) == norm).ToList();
    }

    public async Task<Tool> CreateAsync(ToolInput input, Actor actor, CancellationToken ct = default)
    {
        if (!actor.CanAdd) throw PermissionException.For(actor);
        var t = new Tool { Source = ToolSources.Manual };
        Apply(t, Clean(input), null);
        if (!actor.CanWorkAt(t.Site))
            throw new PermissionException($"Your login can only add tools to: {string.Join(", ", actor.Sites)}");

        await using var db = await dbf.CreateDbContextAsync(ct);
        t.UpdatedBy = actor.Username;
        db.Tools.Add(t);
        await db.SaveChangesAsync(ct);
        db.ToolLogs.Add(new ToolLog
        {
            ToolId = t.Id, Site = t.Site, Action = "create", ByUser = actor.Username,
            Changes = JsonSerializer.Serialize(Snapshot(t).Where(kv => kv.Value is not null).ToDictionary(kv => kv.Key, kv => kv.Value)),
        });
        await db.SaveChangesAsync(ct);
        return t;
    }

    public async Task<Tool> UpdateAsync(int id, ToolInput input, Actor actor, CancellationToken ct = default)
    {
        if (!actor.CanAdd) throw PermissionException.For(actor);
        await using var db = await dbf.CreateDbContextAsync(ct);
        var t = await db.Tools.FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw new ValidationException("That tool no longer exists.");
        if (actor.IsForeman && !actor.CanWorkAt(t.Site))
            throw new PermissionException($"Your login can only change tools at: {string.Join(", ", actor.Sites)}");

        var before = Snapshot(t);
        // foremen: only the bay and status are taken from the input, whatever else was sent
        Apply(t, Clean(input), actor.IsProcurement ? null : Roles.ForemanEditable);
        var after = Snapshot(t);
        var changes = before.Keys.Where(k => !Equals(before[k], after[k])).ToDictionary(k => k, k => new[] { before[k], after[k] });
        if (changes.Count == 0) return t;

        t.UpdatedAt = DateTimeOffset.UtcNow;
        t.UpdatedBy = actor.Username;
        db.ToolLogs.Add(new ToolLog { ToolId = t.Id, Site = t.Site, Action = "update", ByUser = actor.Username, Changes = JsonSerializer.Serialize(changes) });
        await db.SaveChangesAsync(ct);
        return t;
    }

    public async Task DeleteAsync(int id, Actor actor, CancellationToken ct = default)
    {
        if (!actor.IsProcurement) throw PermissionException.For(actor);
        await using var db = await dbf.CreateDbContextAsync(ct);
        var t = await db.Tools.FirstOrDefaultAsync(x => x.Id == id, ct);
        if (t is null) return;
        db.ToolLogs.Add(new ToolLog
        {
            ToolId = t.Id, Site = t.Site, Action = "delete", ByUser = actor.Username,
            Changes = JsonSerializer.Serialize(Snapshot(t)),
        });
        db.Tools.Remove(t);
        await db.SaveChangesAsync(ct);
    }

    public async Task<List<ToolLog>> LogForToolAsync(int id, Actor actor, CancellationToken ct = default)
    {
        if (!actor.IsProcurement) throw PermissionException.For(actor);
        await using var db = await dbf.CreateDbContextAsync(ct);
        return await db.ToolLogs.AsNoTracking().Where(l => l.ToolId == id).OrderByDescending(l => l.Id).Take(200).ToListAsync(ct);
    }

    public sealed record LogEntry(ToolLog Log, string? Description);

    public async Task<List<LogEntry>> RecentLogAsync(Actor actor, int take = 100, CancellationToken ct = default)
    {
        if (!actor.IsProcurement) throw PermissionException.For(actor);
        await using var db = await dbf.CreateDbContextAsync(ct);
        var logs = await db.ToolLogs.AsNoTracking().OrderByDescending(l => l.Id).Take(take).ToListAsync(ct);
        var ids = logs.Where(l => l.ToolId != null).Select(l => l.ToolId!.Value).Distinct().ToList();
        var names = await db.Tools.AsNoTracking().Where(t => ids.Contains(t.Id)).Select(t => new { t.Id, t.Description }).ToListAsync(ct);
        var byId = names.ToDictionary(n => n.Id, n => n.Description);
        return logs.Select(l => new LogEntry(l, l.ToolId is { } tid && byId.TryGetValue(tid, out var d) ? d : null)).ToList();
    }

    // ---------- helpers ----------

    static ToolInput Clean(ToolInput i)
    {
        static string? S(string? v, int max = 2000) { var s = v?.Trim(); return string.IsNullOrEmpty(s) ? null : s.Length > max ? s[..max] : s; }
        var c = new ToolInput
        {
            Site = S(i.Site, 200) ?? "", PurchaseDate = i.PurchaseDate, DateRaw = i.PurchaseDate is null ? S(i.DateRaw, 200) : null,
            OrderNo = S(i.OrderNo, 200), Qty = i.Qty, Description = S(i.Description) ?? "", Bay = S(i.Bay, 200),
            AssignedTo = S(i.AssignedTo, 200), Vendor = S(i.Vendor, 200), Docket = S(i.Docket, 200), Serial = S(i.Serial, 200),
            Notes = S(i.Notes), Section = S(i.Section, 200), Status = S(i.Status, 50) ?? ToolStatuses.InService,
        };
        return c;
    }

    static void Apply(Tool t, ToolInput i, IReadOnlySet<string>? only)
    {
        bool Can(string f) => only is null || only.Contains(f);
        if (Can("status") && !ToolStatuses.All.Contains(i.Status)) throw new ValidationException("Unknown status.");
        if (only is null)
        {
            if (i.Site.Length == 0) throw new ValidationException("Location is required.");
            if (i.Description.Length == 0) throw new ValidationException("Description is required.");
            (t.Site, t.PurchaseDate, t.DateRaw, t.OrderNo, t.Qty, t.Description) = (i.Site, i.PurchaseDate, i.DateRaw, i.OrderNo, i.Qty, i.Description);
            (t.AssignedTo, t.Vendor, t.Docket, t.Serial, t.Notes, t.Section) = (i.AssignedTo, i.Vendor, i.Docket, i.Serial, i.Notes, i.Section);
        }
        if (Can("bay")) t.Bay = i.Bay;
        if (Can("status")) t.Status = i.Status;
    }

    /// <summary>Field values keyed by the snake_case names the Cloudflare version uses in its log.</summary>
    static Dictionary<string, object?> Snapshot(Tool t) => new()
    {
        ["site"] = t.Site, ["purchase_date"] = t.PurchaseDate?.ToString("yyyy-MM-dd"), ["date_raw"] = t.DateRaw,
        ["order_no"] = t.OrderNo, ["qty"] = t.Qty, ["description"] = t.Description, ["bay"] = t.Bay,
        ["assigned_to"] = t.AssignedTo, ["vendor"] = t.Vendor, ["docket"] = t.Docket, ["serial"] = t.Serial,
        ["notes"] = t.Notes, ["section"] = t.Section, ["status"] = t.Status,
    };
}
