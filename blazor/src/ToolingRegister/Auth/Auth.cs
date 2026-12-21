using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Components.Authorization;
using Microsoft.AspNetCore.Components.Server;
using ToolingRegister.Data;
using ToolingRegister.Services;

namespace ToolingRegister.Auth;

public static class AuthSetup
{
    public const string Scheme = CookieAuthenticationDefaults.AuthenticationScheme;

    public static ClaimsPrincipal Principal(AppUser u)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, u.Id.ToString()),
            new(ClaimTypes.Name, u.Username),
            new(ClaimTypes.Role, u.Role),
            new(Actor.StampClaim, u.SecurityStamp),
        };
        if (!string.IsNullOrEmpty(u.Name)) claims.Add(new(Actor.NameClaim, u.Name));
        if (!string.IsNullOrEmpty(u.Sites)) claims.Add(new(Actor.SitesClaim, u.Sites));
        return new ClaimsPrincipal(new ClaimsIdentity(claims, Scheme));
    }

    public static Task SignInAsync(HttpContext http, AppUser u) =>
        http.SignInAsync(Scheme, Principal(u), new AuthenticationProperties { IsPersistent = true });

    public static IServiceCollection AddToolingAuth(this IServiceCollection services)
    {
        services.AddAuthentication(Scheme).AddCookie(Scheme, o =>
        {
            o.Cookie.Name = "tr_session";
            o.Cookie.HttpOnly = true;
            o.Cookie.SameSite = SameSiteMode.Lax;
            o.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            o.ExpireTimeSpan = TimeSpan.FromDays(30);
            o.SlidingExpiration = true;
            o.LoginPath = "/account/login";
            o.AccessDeniedPath = "/";
            // Every request: the user must still be active and nothing about their access changed since sign-in.
            o.Events.OnValidatePrincipal = async ctx =>
            {
                var p = ctx.Principal;
                if (!int.TryParse(p?.FindFirstValue(ClaimTypes.NameIdentifier), out var id)) { ctx.RejectPrincipal(); return; }
                var users = ctx.HttpContext.RequestServices.GetRequiredService<UserService>();
                if (await users.ValidateAsync(id, p!.FindFirstValue(Actor.StampClaim)) is null)
                {
                    ctx.RejectPrincipal();
                    await ctx.HttpContext.SignOutAsync(Scheme);
                }
            };
        });
        services.AddAuthorization();
        services.AddCascadingAuthenticationState();
        services.AddScoped<AuthenticationStateProvider, RevalidatingAuthStateProvider>();
        services.AddScoped<CurrentUser>();
        return services;
    }
}

/// <summary>
/// Blazor Server keeps the sign-in from when the page opened. This re-checks it every minute so a disabled user,
/// a password reset or an access change takes effect on open pages too.
/// </summary>
public sealed class RevalidatingAuthStateProvider(ILoggerFactory loggerFactory, IServiceScopeFactory scopes)
    : RevalidatingServerAuthenticationStateProvider(loggerFactory)
{
    protected override TimeSpan RevalidationInterval => TimeSpan.FromMinutes(1);

    protected override async Task<bool> ValidateAuthenticationStateAsync(AuthenticationState state, CancellationToken ct)
    {
        var p = state.User;
        if (p.Identity?.IsAuthenticated != true) return true;
        if (!int.TryParse(p.FindFirstValue(ClaimTypes.NameIdentifier), out var id)) return false;
        await using var scope = scopes.CreateAsyncScope();
        var users = scope.ServiceProvider.GetRequiredService<UserService>();
        return await users.ValidateAsync(id, p.FindFirstValue(Actor.StampClaim), ct) is not null;
    }
}
