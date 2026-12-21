using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using ToolingRegister.Data;
using ToolingRegister.Domain;

namespace ToolingRegister.Services;

public sealed class UserInput
{
    public string Username { get; set; } = "";
    public string? Name { get; set; }
    public string Role { get; set; } = Roles.Foreman;
    public List<string> Sites { get; set; } = [];
    /// <summary>Temporary password for a new user, or a reset. Blank on edit = keep.</summary>
    public string? Password { get; set; }
    public bool Active { get; set; } = true;
}

public enum LoginOutcome { Ok, Wrong, Disabled, LockedOut }
public sealed record LoginResult(LoginOutcome Outcome, AppUser? User, string? Message);

/// <summary>Logins. Procurement manages users; everyone can change their own password.</summary>
public partial class UserService(IDbContextFactory<ToolingDbContext> dbf, IConfiguration config)
{
    const int MaxFails = 8;
    static readonly TimeSpan LockFor = TimeSpan.FromMinutes(15);

    int Iterations => config.GetValue("Auth:Pbkdf2Iterations", Passwords.DefaultIterations);

    public async Task<bool> NeedsSetupAsync(CancellationToken ct = default)
    {
        await using var db = await dbf.CreateDbContextAsync(ct);
        return !await db.Users.AnyAsync(ct);
    }

    /// <summary>Creates the first procurement login. Only works while there are no users.</summary>
    public async Task<AppUser> SetupAsync(string username, string? name, string password, string? setupKey, CancellationToken ct = default)
    {
        var required = config["Auth:SetupKey"];
        if (!string.IsNullOrEmpty(required) && setupKey != required) throw new ValidationException("Setup key is wrong.");
        await using var db = await dbf.CreateDbContextAsync(ct);
        if (await db.Users.AnyAsync(ct)) throw new ValidationException("Setup has already been done. Sign in instead.");
        var u = new AppUser
        {
            Username = CleanUsername(username), Name = CleanName(name), Role = Roles.Procurement,
            PasswordHash = HashChecked(password), MustChange = false, LastLogin = DateTimeOffset.UtcNow,
        };
        db.Users.Add(u);
        await db.SaveChangesAsync(ct);
        return u;
    }

    public async Task<LoginResult> LoginAsync(string username, string password, CancellationToken ct = default)
    {
        var name = (username ?? "").Trim().ToLowerInvariant();
        await using var db = await dbf.CreateDbContextAsync(ct);
        var u = await db.Users.FirstOrDefaultAsync(x => x.Username == name, ct);
        if (u is null) return new(LoginOutcome.Wrong, null, "Wrong username or password.");
        if (u.LockedUntil is { } until && until > DateTimeOffset.UtcNow)
            return new(LoginOutcome.LockedOut, null, $"Too many failed attempts. Try again in {Math.Ceiling((until - DateTimeOffset.UtcNow).TotalMinutes)} minutes or ask procurement to reset your password.");
        if (!Passwords.Verify(password ?? "", u.PasswordHash))
        {
            u.FailedLogins++;
            if (u.FailedLogins >= MaxFails) { u.LockedUntil = DateTimeOffset.UtcNow + LockFor; u.FailedLogins = 0; }
            await db.SaveChangesAsync(ct);
            return new(LoginOutcome.Wrong, null, "Wrong username or password.");
        }
        if (!u.Active) return new(LoginOutcome.Disabled, null, "This account is disabled.");
        (u.FailedLogins, u.LockedUntil, u.LastLogin) = (0, null, DateTimeOffset.UtcNow);
        await db.SaveChangesAsync(ct);
        return new(LoginOutcome.Ok, u, null);
    }

    /// <summary>Used by the auth cookie check: the user if still active and the stamp matches.</summary>
    public async Task<AppUser?> ValidateAsync(int id, string? stamp, CancellationToken ct = default)
    {
        await using var db = await dbf.CreateDbContextAsync(ct);
        var u = await db.Users.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id, ct);
        return u is { Active: true } && u.SecurityStamp == stamp ? u : null;
    }

    public async Task<AppUser> ChangeOwnPasswordAsync(int userId, string current, string next, CancellationToken ct = default)
    {
        await using var db = await dbf.CreateDbContextAsync(ct);
        var u = await db.Users.FirstOrDefaultAsync(x => x.Id == userId, ct) ?? throw new ValidationException("Sign in first.");
        if (!Passwords.Verify(current ?? "", u.PasswordHash)) throw new ValidationException("Current password is wrong.");
        u.PasswordHash = HashChecked(next);
        u.MustChange = false;
        u.SecurityStamp = NewStamp(); // signs out other devices; the caller re-issues this device's cookie
        await db.SaveChangesAsync(ct);
        return u;
    }

    // ---------- procurement: manage users ----------

    public async Task<List<AppUser>> ListAsync(Actor actor, CancellationToken ct = default)
    {
        Require(actor);
        await using var db = await dbf.CreateDbContextAsync(ct);
        var list = await db.Users.AsNoTracking().ToListAsync(ct);
        return list.OrderByDescending(u => u.Active).ThenBy(u => u.Role).ThenBy(u => u.Username).ToList();
    }

    public async Task<AppUser> CreateAsync(UserInput input, Actor actor, CancellationToken ct = default)
    {
        Require(actor);
        var username = CleanUsername(input.Username);
        var role = CleanRole(input.Role);
        if (string.IsNullOrEmpty(input.Password)) throw new ValidationException("Set a temporary password.");
        await using var db = await dbf.CreateDbContextAsync(ct);
        if (await db.Users.AnyAsync(u => u.Username == username, ct)) throw new ValidationException("That username is taken.");
        var u = new AppUser
        {
            Username = username, Name = CleanName(input.Name), Role = role, Sites = SitesJson(role, input.Sites),
            PasswordHash = HashChecked(input.Password, "Temporary password: "), MustChange = true,
        };
        db.Users.Add(u);
        await db.SaveChangesAsync(ct);
        return u;
    }

    public async Task<AppUser> UpdateAsync(int id, UserInput input, Actor actor, CancellationToken ct = default)
    {
        Require(actor);
        await using var db = await dbf.CreateDbContextAsync(ct);
        var u = await db.Users.FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw new ValidationException("User not found.");
        var role = CleanRole(input.Role);
        var sites = SitesJson(role, input.Sites);
        var otherProcurement = await db.Users.CountAsync(x => x.Role == Roles.Procurement && x.Active && x.Id != id, ct);

        if (u.Role == Roles.Procurement && (role != Roles.Procurement || !input.Active) && otherProcurement == 0)
            throw new ValidationException("Keep at least one active procurement login.");
        if (!input.Active && id == actor.UserId) throw new ValidationException("You can't disable your own login.");

        var accessChanged = u.Role != role || u.Sites != sites || u.Active != input.Active;
        (u.Name, u.Role, u.Sites, u.Active) = (CleanName(input.Name), role, sites, input.Active);
        if (!string.IsNullOrEmpty(input.Password))
        {
            u.PasswordHash = HashChecked(input.Password, "New password: ");
            u.MustChange = true;
            (u.FailedLogins, u.LockedUntil) = (0, null);
            accessChanged = true;
        }
        if (accessChanged) u.SecurityStamp = NewStamp(); // signs them out so the change applies straight away
        await db.SaveChangesAsync(ct);
        return u;
    }

    public async Task DeleteAsync(int id, Actor actor, CancellationToken ct = default)
    {
        Require(actor);
        if (id == actor.UserId) throw new ValidationException("You can't delete your own login.");
        await using var db = await dbf.CreateDbContextAsync(ct);
        var u = await db.Users.FirstOrDefaultAsync(x => x.Id == id, ct);
        if (u is null) return;
        if (u.Role == Roles.Procurement && u.Active && await db.Users.CountAsync(x => x.Role == Roles.Procurement && x.Active && x.Id != id, ct) == 0)
            throw new ValidationException("Keep at least one active procurement login.");
        db.Users.Remove(u);
        await db.SaveChangesAsync(ct);
    }

    // ---------- helpers ----------

    static void Require(Actor a) { if (!a.IsProcurement) throw PermissionException.For(a); }

    string HashChecked(string? pw, string prefix = "")
    {
        if (Passwords.Problem(pw) is { } p) throw new ValidationException(prefix + (prefix.Length > 0 ? p.ToLowerInvariant() : p) + ".");
        return Passwords.Hash(pw!, Iterations);
    }

    static string NewStamp() => Guid.NewGuid().ToString("N");

    public static string CleanUsername(string? v)
    {
        var s = (v ?? "").Trim().ToLowerInvariant();
        if (!UsernameRe().IsMatch(s)) throw new ValidationException("Username: 2 to 60 characters, letters, numbers and . _ @ - only.");
        return s;
    }

    static string? CleanName(string? v) { var s = v?.Trim(); return string.IsNullOrEmpty(s) ? null : s.Length > 80 ? s[..80] : s; }

    static string CleanRole(string? v) => Roles.All.Contains(v ?? "") ? v! : throw new ValidationException("Pick an access level.");

    static string? SitesJson(string role, IEnumerable<string>? sites)
    {
        if (role != Roles.Foreman) return null;
        var list = (sites ?? []).Select(s => s.Trim()).Where(s => s.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).Take(50).ToList();
        return list.Count == 0 ? null : JsonSerializer.Serialize(list);
    }

    [GeneratedRegex(@"^[a-z0-9._@-]{2,60}$")] private static partial Regex UsernameRe();
}
