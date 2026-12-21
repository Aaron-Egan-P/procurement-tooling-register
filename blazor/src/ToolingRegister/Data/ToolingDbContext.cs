using Microsoft.EntityFrameworkCore;

namespace ToolingRegister.Data;

public class ToolingDbContext(DbContextOptions<ToolingDbContext> options) : DbContext(options)
{
    public DbSet<Tool> Tools => Set<Tool>();
    public DbSet<ImportBatch> Imports => Set<ImportBatch>();
    public DbSet<ToolLog> ToolLogs => Set<ToolLog>();
    public DbSet<AppUser> Users => Set<AppUser>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        // Own schema so these tables can sit inside an existing HenCo database without clashing.
        b.HasDefaultSchema("tooling");

        b.Entity<Tool>(e =>
        {
            e.ToTable("tools");
            e.Property(x => x.Site).HasMaxLength(200).IsRequired();
            e.Property(x => x.DateRaw).HasMaxLength(200);
            e.Property(x => x.OrderNo).HasMaxLength(200);
            e.Property(x => x.Qty).HasPrecision(12, 3);
            e.Property(x => x.Description).HasMaxLength(2000).IsRequired();
            e.Property(x => x.Bay).HasMaxLength(200);
            e.Property(x => x.AssignedTo).HasMaxLength(200);
            e.Property(x => x.Vendor).HasMaxLength(200);
            e.Property(x => x.Docket).HasMaxLength(200);
            e.Property(x => x.Serial).HasMaxLength(200);
            e.Property(x => x.Notes).HasMaxLength(2000);
            e.Property(x => x.Section).HasMaxLength(200);
            e.Property(x => x.Status).HasMaxLength(50).IsRequired();
            e.Property(x => x.Source).HasMaxLength(20).IsRequired();
            e.Property(x => x.Fingerprint).HasMaxLength(40);
            e.Property(x => x.UpdatedBy).HasMaxLength(100);
            e.HasIndex(x => x.Site);
            e.HasIndex(x => x.Fingerprint);
            e.HasIndex(x => x.Serial);
        });

        b.Entity<ImportBatch>(e =>
        {
            e.ToTable("imports");
            e.Property(x => x.Filename).HasMaxLength(300);
            e.Property(x => x.Sheet).HasMaxLength(200);
            e.Property(x => x.Site).HasMaxLength(200).IsRequired();
            e.Property(x => x.Mode).HasMaxLength(20).IsRequired();
            e.Property(x => x.CreatedBy).HasMaxLength(100);
        });

        b.Entity<ToolLog>(e =>
        {
            e.ToTable("tool_log");
            e.Property(x => x.Site).HasMaxLength(200);
            e.Property(x => x.Action).HasMaxLength(20).IsRequired();
            e.Property(x => x.ByUser).HasColumnName("by_user").HasMaxLength(100);
            e.HasIndex(x => x.ToolId);
        });

        b.Entity<AppUser>(e =>
        {
            e.ToTable("users");
            e.Property(x => x.Username).HasMaxLength(60).IsRequired();
            e.Property(x => x.Name).HasMaxLength(80);
            e.Property(x => x.Role).HasMaxLength(20).IsRequired();
            e.Property(x => x.Sites).HasMaxLength(4000);
            e.Property(x => x.PasswordHash).HasMaxLength(200).IsRequired();
            e.Property(x => x.SecurityStamp).HasMaxLength(64).IsRequired();
            e.HasIndex(x => x.Username).IsUnique();
        });

        // snake_case column names (purchase_date, order_no, assigned_to…), the same as the Cloudflare D1 tables,
        // so the live register can be copied across. Explicit HasColumnName calls above win.
        foreach (var entity in b.Model.GetEntityTypes())
            foreach (var prop in entity.GetProperties())
                if (prop.GetColumnName() == prop.Name)
                    prop.SetColumnName(ToSnakeCase(prop.Name));
    }

    static string ToSnakeCase(string name) =>
        string.Concat(name.Select((c, i) => i > 0 && char.IsUpper(c) ? "_" + char.ToLowerInvariant(c) : char.ToLowerInvariant(c).ToString()));
}
