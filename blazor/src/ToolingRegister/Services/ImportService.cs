using Microsoft.EntityFrameworkCore;
using ToolingRegister.Data;
using ToolingRegister.Domain;

namespace ToolingRegister.Services;

public enum ImportMode
{
    /// <summary>Skip rows already imported (matched by fingerprint). Safe to re-upload the same workbook.</summary>
    New,
    /// <summary>Delete the location's previously imported rows, then import. Tools added in the app are kept.</summary>
    Replace,
    /// <summary>Import every row, duplicates included.</summary>
    Append,
}

public sealed record ImportResult(string Sheet, string Site, int Inserted, int Skipped, int Deleted);

public class ImportService(IDbContextFactory<ToolingDbContext> dbf)
{
    public const long MaxUploadBytes = 25 * 1024 * 1024;

    /// <summary>Reads the workbook. Each sheet is a location.</summary>
    public static List<ParsedSheet> Parse(Stream xlsx) => RegisterParser.ParseWorkbook(xlsx);

    /// <summary>Imports one sheet into a location. Procurement only. Runs in one transaction.</summary>
    public async Task<ImportResult> ImportAsync(ParsedSheet sheet, string site, ImportMode mode, string? filename, Actor actor, CancellationToken ct = default)
    {
        if (!actor.IsProcurement) throw PermissionException.For(actor);
        site = site.Trim();
        if (site.Length == 0) throw new ValidationException("Location name is required.");

        await using var db = await dbf.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);

        var deleted = 0;
        var existing = new Dictionary<string, int>(); // fingerprint -> rows still to match
        if (mode == ImportMode.Replace)
        {
            deleted = await db.Tools.Where(t => t.Site == site && t.Source == ToolSources.Import).ExecuteDeleteAsync(ct);
        }
        else if (mode == ImportMode.New)
        {
            var fps = await db.Tools.AsNoTracking()
                .Where(t => t.Site == site && t.Fingerprint != null)
                .Select(t => t.Fingerprint!)
                .ToListAsync(ct);
            foreach (var fp in fps) existing[fp] = existing.GetValueOrDefault(fp) + 1;
        }

        var batch = new ImportBatch { Filename = Trim(filename, 300), Sheet = Trim(sheet.Sheet, 200), Site = site, Mode = mode.ToString().ToLowerInvariant(), CreatedBy = actor.Username };
        db.Imports.Add(batch);
        await db.SaveChangesAsync(ct);

        int inserted = 0, skipped = 0;
        foreach (var r in sheet.Rows)
        {
            var desc = Trim(r.Description, 2000);
            if (desc is null) { skipped++; continue; }
            var row = new Tool
            {
                Site = site, PurchaseDate = r.PurchaseDate, DateRaw = Trim(r.DateRaw, 200), OrderNo = Trim(r.OrderNo, 200), Qty = r.Qty,
                Description = desc, Bay = Trim(r.Bay, 200), AssignedTo = Trim(r.AssignedTo, 200), Vendor = Trim(r.Vendor, 200),
                Docket = Trim(r.Docket, 200), Serial = Trim(r.Serial, 200), Notes = Trim(r.Notes, 2000), Section = Trim(r.Section, 200),
                Source = ToolSources.Import, ImportId = batch.Id, SourceRow = r.SourceRow, UpdatedBy = actor.Username,
            };
            row.Fingerprint = Fingerprint.Of(site, row.PurchaseDate, row.DateRaw, row.OrderNo, row.Qty, row.Description,
                row.Bay, row.AssignedTo, row.Vendor, row.Docket, row.Serial);
            if (existing.TryGetValue(row.Fingerprint, out var n) && n > 0) { existing[row.Fingerprint] = n - 1; skipped++; continue; }
            db.Tools.Add(row);
            inserted++;
        }
        (batch.Inserted, batch.Skipped, batch.Deleted) = (inserted, skipped, deleted);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return new ImportResult(sheet.Sheet, site, inserted, skipped, deleted);
    }

    public async Task<List<ImportBatch>> HistoryAsync(Actor actor, CancellationToken ct = default)
    {
        if (!actor.IsProcurement) throw PermissionException.For(actor);
        await using var db = await dbf.CreateDbContextAsync(ct);
        return await db.Imports.AsNoTracking().OrderByDescending(i => i.Id).Take(100).ToListAsync(ct);
    }

    static string? Trim(string? v, int max)
    {
        var s = v?.Trim();
        return string.IsNullOrEmpty(s) ? null : s.Length > max ? s[..max] : s;
    }
}
