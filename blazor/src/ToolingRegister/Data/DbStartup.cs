using Microsoft.EntityFrameworkCore;

namespace ToolingRegister.Data;

public static class DbStartup
{
    /// <summary>Applies EF Core migrations. Turn off with Database:MigrateOnStartup = false and migrate from your pipeline instead.</summary>
    public static async Task MigrateAsync(IServiceProvider services, CancellationToken ct = default)
    {
        await using var scope = services.CreateAsyncScope();
        var dbf = scope.ServiceProvider.GetRequiredService<IDbContextFactory<ToolingDbContext>>();
        await using var db = await dbf.CreateDbContextAsync(ct);
        if (!db.Database.GetMigrations().Any())
            throw new InvalidOperationException(
                "No EF Core migrations found. Create the first one with: dotnet ef migrations add InitialCreate -o Data/Migrations");
        await db.Database.MigrateAsync(ct);
    }
}
