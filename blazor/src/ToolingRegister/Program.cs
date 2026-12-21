using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using ToolingRegister.Auth;
using ToolingRegister.Components;
using ToolingRegister.Data;
using ToolingRegister.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddRazorComponents()
    .AddInteractiveServerComponents();

// Blazor Server: short-lived DbContexts from a factory, one per operation, never one per circuit.
builder.Services.AddDbContextFactory<ToolingDbContext>(o =>
    o.UseNpgsql(builder.Configuration.GetConnectionString("Tooling")
        ?? throw new InvalidOperationException("Connection string 'Tooling' is not set.")));

builder.Services.AddToolingAuth();
builder.Services.AddScoped<ToolService>();
builder.Services.AddScoped<ImportService>();
builder.Services.AddScoped<UserService>();
builder.Services.AddScoped<ToastService>();
builder.Services.AddScoped<RegisterEvents>();

var app = builder.Build();

if (!app.Environment.IsDevelopment())
{
    app.UseExceptionHandler("/Error", createScopeForErrors: true);
    app.UseHsts();
}

app.UseHttpsRedirection();
app.UseStaticFiles();
app.UseAuthentication();
app.UseAuthorization();
app.UseAntiforgery();

// Excel export. Blazor Server can't stream a file to the browser itself, so the pages link here.
// Read-only data, so anyone can export (same as the Cloudflare version).
app.MapGet("/files/export.xlsx", async (string? site, string? q, string? status, ToolService tools, CancellationToken ct) =>
{
    var rows = ToolService.Filter(await tools.ListAsync(string.IsNullOrEmpty(site) ? null : site, ct), q, status);
    var name = string.IsNullOrEmpty(site) ? "All locations" : site;
    return Results.File(ExportService.Build(rows, name), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ExportService.FileName(name));
});

app.MapPost("/account/logout", async (HttpContext http) =>
{
    await http.SignOutAsync(AuthSetup.Scheme);
    return Results.LocalRedirect("~/");
});

app.MapRazorComponents<App>()
    .AddInteractiveServerRenderMode();

if (app.Configuration.GetValue("Database:MigrateOnStartup", true))
    await DbStartup.MigrateAsync(app.Services);

app.Run();
