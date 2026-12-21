# Tooling Register: Blazor version

A port of the Procurement Tooling Register (the Cloudflare Workers version in the root of this repo) to **.NET 8, Blazor Server, EF Core and PostgreSQL**, so it can be folded into the other HenCo / Move Yourself web apps. It isn't hosted anywhere. The live app is still the Cloudflare one.

It has the same features and rules as the live app:

- **All locations:** one card per location (one per sheet in the Excel register) showing tool lines, items, bays and last purchase date. Searching here covers every location, and results are grouped by location, then bay.
- **Location page:** tools are broken into **bay sections**. Each section can be collapsed, has jump chips, an **Add** button that fills in the bay, and a header showing who the bay is assigned to. `1`, `#1`, `Bay 1` and `BAY No. 1` share one section, and `S/V` becomes "Service vehicles". Each location has search and a status filter.
- **Tool dialog:** add, edit, view and delete tools, with a status (In service, Repair / warranty, Lost / stolen, Written off, Consumable). Procurement can see each tool's change history.
- **Serial check:** a confirmation step runs before a tool is added, or before its serial is changed. It shows the serial one character per box and highlights letters that look like digits (O, I, L, S, B, Z). It warns if that serial is already in the register, and asks for confirmation if no serial was entered.
- **Excel import:** upload the workbook, tick the sheets, rename the location if needed, preview, then import. There are three modes: add new rows only (de-duplicated, so the same file can be re-uploaded), replace, or append. The parser gives the same output as the live one: all 16 sheets and 1,647 rows were compared field by field and matched.
- **Export:** downloads the current view as an .xlsx file.
- **Logins:**

  | Who | Can do |
  |---|---|
  | Procurement | Everything, including import, the Activity page and the Users page |
  | Foreman | Add tools, and change the **bay** and **status** of existing tools. Can be limited to certain locations |
  | Not signed in | View and export only |

  The first visit to the sign-in page creates the first procurement login. Temporary passwords must be changed at first sign-in. After 8 wrong passwords the account is locked for 15 minutes. Disabling a user, resetting a password, or changing someone's role or locations signs them out everywhere. Open pages are re-checked every minute.
- **Other:** an Activity page lists recent changes and imports. There's light and dark mode, shortcuts (`N` add tool, `/` search) and a bottom bar on phones.

## Status

- **The app and the unit tests compile, and all 54 tests pass.** The UI was clicked through in Chrome against an in-memory database. That covered first-run setup, Excel import with preview, location and bay pages in light and dark mode, adding a tool through the serial check (including the duplicate warning), editing, search across all locations, adding a foreman limited to one location, the forced password change, a foreman changing bay and status, a foreman getting read-only access at another location, the Activity page, Excel export and the phone layout.
- **Not yet run against a real PostgreSQL database.** The build machine couldn't reach NuGet, so EF Core, Npgsql and xUnit were replaced by stand-ins to compile and test. The first `dotnet build` on a normal machine is the first real compile against EF Core 8.0.11 and Npgsql 8.0.11.
- **There's no EF migration in the repo yet.** Create it as the first step (see below). If you forget, the app stops on startup with a clear message.
- **No third-party Excel library.** `.xlsx` files are read and written with `System.IO.Compression` and XML (`Domain/Xlsx.cs`), so there's nothing extra to license or update.

## Run it locally

```bash
cd blazor
dotnet tool install --global dotnet-ef --version 8.0.11   # once
# Point ConnectionStrings:Tooling in src/ToolingRegister/appsettings.json at a Postgres database, then:
cd src/ToolingRegister
dotnet ef migrations add InitialCreate -o Data/Migrations
dotnet run
```

Open the site and click **Sign in** to create the first procurement login, then use **Import Excel** in the sidebar.

On startup the app applies migrations. To turn that off in production, set `"Database": { "MigrateOnStartup": false }` and apply migrations from your pipeline instead.

Settings in `appsettings.json`:

| Key | What it does |
|---|---|
| `ConnectionStrings:Tooling` | Postgres connection string |
| `Auth:SetupKey` | If set, the first-login form asks for this key. Use it if the site is reachable before you've created the first login |
| `Auth:Pbkdf2Iterations` | Password hashing cost (default 100,000). Existing hashes keep working if you change it, because each hash stores its own count |

To run the tests, run `dotnet test` from `blazor/`.

## Layout

```
blazor/
  ToolingRegister.sln
  src/ToolingRegister/
    Program.cs                    DI, DbContext factory, cookie auth, /files/export.xlsx, /account/logout
    Auth/Auth.cs                  cookie setup (checks the user is still active on every request), revalidating auth state
    Data/
      Entities.cs                 Tool, ImportBatch, ToolLog, AppUser
      ToolingDbContext.cs         "tooling" schema, snake_case columns (same names as the D1 tables), indexes
      DbStartup.cs                applies migrations
    Domain/                       pure logic, no EF; unit tested
      Xlsx.cs                     minimal .xlsx reader / writer
      RegisterParser.cs           Excel register → rows (port of public/js/parse.js)
      Register.cs                 statuses, roles, bay grouping, fingerprint, serial helpers, password hashing, formatting
    Services/
      ToolService.cs              list, search, create / update / delete with the role rules, history
      ImportService.cs            import a sheet (new / replace / append) in one transaction
      UserService.cs              sign-in with lockout, first-run setup, manage users, change password
      ExportService.cs            Excel export (+ ToastService, RegisterEvents)
      Actor.cs                    who is acting: role, location limits; ValidationException / PermissionException
    Components/
      Layout/MainLayout.razor     sidebar with locations, account, import, theme (bottom bar on phones)
      Pages/Home.razor            all locations + search everything
      Pages/Site.razor            one location in bay sections (/site/{name})
      Pages/Activity.razor, Users.razor
      Account/Login.razor         sign-in and first-run setup (server-rendered form)
      Account/Password.razor      change password / forced change after a temporary password
      Shared/ToolDialog.razor     add / edit / view a tool
      Shared/SerialCheckDialog.razor, ImportDialog.razor, UserDialog.razor, BaySection.razor, LogLine.razor
    wwwroot/                      app.css (same styles as the live version), fonts (Barlow, OFL), logo, js/interop.js
  tests/ToolingRegister.Tests/    xUnit: parser, dates, bays, fingerprint, passwords, serials, filter, xlsx round trip
```

## Rules are enforced in the services

The pages hide buttons a user can't use, but the checks that matter are in `ToolService`, `ImportService` and `UserService`. Every method that changes data takes an `Actor` and throws `PermissionException` if it isn't allowed. For example, `ToolService.UpdateAsync` only copies the bay and status from the input when the actor is a foreman, whatever else is sent. If you call the services from another app, pass the right `Actor`.

## Folding it into another app

- **Schema:** everything sits in its own Postgres schema, **`tooling`**, so it can share a database with other HenCo apps. Change `HasDefaultSchema("tooling")` in `ToolingDbContext` if you'd rather not.
- **Merging into an existing DbContext:** copy the `OnModelCreating` body and the four entities into it, then register `ToolService`, `ImportService` and `UserService` against your context. They use `IDbContextFactory<T>` with one short-lived context per operation, which is the safe pattern for Blazor Server.
- **Pages:** they only depend on the services, not on EF. Move `Components/Pages` and `Components/Shared` across as-is. They need `wwwroot/app.css`, `wwwroot/js/interop.js` and `<IconSprite />` in the layout.
- **Using your app's existing logins instead:** build an `Actor` from your own `ClaimsPrincipal` (role `procurement` or `foreman`, plus an optional list of locations) in `CurrentUser`, and drop `Auth/`, `Account/`, `UserService`, the `users` table and the Users page.

## Moving the live data across

The table and column names match the Cloudflare D1 database (`tools`, `imports`, `tool_log`, `users`; `purchase_date`, `order_no`, `assigned_to`, `by_user`…), so the live register can be copied with an export and an insert script:

```bash
# from the repo root (the Cloudflare version)
npx wrangler d1 export tooling-register --remote --no-schema --output=d1-data.sql
```

Things to know when copying:

- **Timestamps:** D1 keeps them as text, which Postgres `timestamptz` / `date` columns accept as-is.
- **De-duplication:** fingerprints are calculated the same way in both versions, so re-uploading the workbook after the move still skips rows that are already there.
- **Users:** password hashes use the same `pbkdf2$…` format, so people can keep their passwords. Give each copied user a `security_stamp` (any random text), and set `failed_logins` to 0. The D1 `sessions` and `login_failures` tables aren't needed; everyone signs in again.
- **Identity sequences:** reset them after inserting: `SELECT setval(pg_get_serial_sequence('tooling.tools','id'), max(id)) FROM tooling.tools;` and the same for `imports`, `tool_log` and `users`.
