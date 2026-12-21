namespace ToolingRegister.Data;

/// <summary>One line in the register. Table and column names match the Cloudflare D1 "tools" table.</summary>
public class Tool
{
    public int Id { get; set; }
    /// <summary>Location. One sheet in the old workbook = one location.</summary>
    public string Site { get; set; } = "";
    public DateOnly? PurchaseDate { get; set; }
    /// <summary>Original date text when it wasn't a clean date.</summary>
    public string? DateRaw { get; set; }
    public string? OrderNo { get; set; }
    public decimal? Qty { get; set; }
    public string Description { get; set; } = "";
    public string? Bay { get; set; }
    /// <summary>Person, department or service vehicle rego.</summary>
    public string? AssignedTo { get; set; }
    public string? Vendor { get; set; }
    public string? Docket { get; set; }
    /// <summary>Serial number or engraved code.</summary>
    public string? Serial { get; set; }
    public string? Notes { get; set; }
    /// <summary>Sub-heading from the sheet, e.g. "SERVICE VEHICLE - S480-DLK".</summary>
    public string? Section { get; set; }
    public string Status { get; set; } = Domain.ToolStatuses.InService;
    /// <summary>"manual" (added in the app) or "import".</summary>
    public string Source { get; set; } = ToolSources.Manual;
    public int? ImportId { get; set; }
    public int? SourceRow { get; set; }
    /// <summary>Set on import; used to skip rows that were already imported.</summary>
    public string? Fingerprint { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
    public string? UpdatedBy { get; set; }
}

public static class ToolSources
{
    public const string Manual = "manual";
    public const string Import = "import";
}

/// <summary>One sheet imported from an Excel upload.</summary>
public class ImportBatch
{
    public int Id { get; set; }
    public string? Filename { get; set; }
    public string? Sheet { get; set; }
    public string Site { get; set; } = "";
    public string Mode { get; set; } = "";
    public int Inserted { get; set; }
    public int Skipped { get; set; }
    public int Deleted { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public string? CreatedBy { get; set; }
}

/// <summary>Change history: create / update / delete, with the changed fields as JSON.</summary>
public class ToolLog
{
    public int Id { get; set; }
    public int? ToolId { get; set; }
    public string? Site { get; set; }
    public string Action { get; set; } = "";
    /// <summary>update: {"field":[old,new]}; create: the new values; delete: the whole row.</summary>
    public string? Changes { get; set; }
    public DateTimeOffset At { get; set; } = DateTimeOffset.UtcNow;
    public string? ByUser { get; set; }
}

public class AppUser
{
    public int Id { get; set; }
    /// <summary>Stored lower-case.</summary>
    public string Username { get; set; } = "";
    public string? Name { get; set; }
    public string Role { get; set; } = Domain.Roles.Foreman;
    /// <summary>JSON array of locations a foreman may work at; null = any.</summary>
    public string? Sites { get; set; }
    /// <summary>pbkdf2$iterations$salt$hash (same format as the Cloudflare version).</summary>
    public string PasswordHash { get; set; } = "";
    /// <summary>Ask for a new password at next sign-in (temporary password).</summary>
    public bool MustChange { get; set; } = true;
    public bool Active { get; set; } = true;
    /// <summary>Changes whenever the password, role, locations or active flag change; signs the user out everywhere.</summary>
    public string SecurityStamp { get; set; } = Guid.NewGuid().ToString("N");
    public int FailedLogins { get; set; }
    public DateTimeOffset? LockedUntil { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? LastLogin { get; set; }
}
