using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Components.Authorization;
using ToolingRegister.Domain;

namespace ToolingRegister.Services;

/// <summary>Who is doing something. Anonymous = read only.</summary>
public sealed record Actor(int? UserId, string? Username, string? Name, string? Role, IReadOnlyList<string> Sites)
{
    public static readonly Actor Anonymous = new(null, null, null, null, []);

    public bool SignedIn => UserId is not null;
    public bool IsProcurement => Role == Roles.Procurement;
    public bool IsForeman => Role == Roles.Foreman;
    /// <summary>Procurement and foremen can add tools.</summary>
    public bool CanAdd => IsProcurement || IsForeman;
    public string DisplayName => Name ?? Username ?? "";

    /// <summary>Foremen limited to certain locations can only add or change tools there. Empty list = any location.</summary>
    public bool CanWorkAt(string site) =>
        IsProcurement || (IsForeman && (Sites.Count == 0 || Sites.Any(s => string.Equals(s, site, StringComparison.OrdinalIgnoreCase))));

    // ---- claims ----
    public const string StampClaim = "tr:stamp";
    public const string SitesClaim = "tr:sites";
    public const string NameClaim = "tr:name";

    public static Actor FromPrincipal(ClaimsPrincipal? p)
    {
        if (p?.Identity?.IsAuthenticated != true || !int.TryParse(p.FindFirstValue(ClaimTypes.NameIdentifier), out var id)) return Anonymous;
        var sites = ParseSites(p.FindFirstValue(SitesClaim));
        return new Actor(id, p.FindFirstValue(ClaimTypes.Name), p.FindFirstValue(NameClaim), p.FindFirstValue(ClaimTypes.Role), sites);
    }

    public static IReadOnlyList<string> ParseSites(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return [];
        try { return JsonSerializer.Deserialize<List<string>>(json) ?? []; } catch (JsonException) { return []; }
    }
}

/// <summary>Scoped helper for components: the signed-in user for this circuit.</summary>
public sealed class CurrentUser(AuthenticationStateProvider auth)
{
    public async Task<Actor> GetAsync() => Actor.FromPrincipal((await auth.GetAuthenticationStateAsync()).User);
}

/// <summary>Bad input; the message is shown to the user.</summary>
public sealed class ValidationException(string message) : Exception(message);

/// <summary>The signed-in user (or anonymous visitor) isn't allowed to do this; the message is shown to the user.</summary>
public sealed class PermissionException(string message) : Exception(message)
{
    public static PermissionException For(Actor a) =>
        new(a.SignedIn ? "Your login doesn't have access to do that." : "Sign in to do that.");
}
