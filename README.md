# Procurement Tooling Register

> **This branch (`blazor-port`) also contains a .NET 8 / Blazor Server / PostgreSQL version of the app in [`blazor/`](blazor/README.md)**, for folding into the other HenCo web apps. The Cloudflare version below is still the live one.

Web replacement for `Tool_Register_2022.xlsx`. It runs on a Cloudflare Worker with a D1 database. Each sheet in the workbook becomes a **site**, and the whole workbook can be uploaded again at any time.

- `public/` holds the frontend (plain HTML/JS, no build step). SheetJS is vendored in `public/vendor/`; Barlow fonts (OFL) are in `public/fonts/`.
- `public/js/parse.js` is the Excel parser, shared by the browser and `scripts/import.mjs`.
- `src/index.js` is the Worker API.
- `migrations/` holds the D1 schema.

## Features

- Styled to match IRD Job Cards (HenCo orange, Barlow type), with **light and dark mode** that follows the device setting and can be toggled from the sidebar
- **All locations**: one card per location (one per sheet in the workbook) showing tool lines, items, bays and last purchase date. Searching here covers every location, and results are grouped by location, then bay
- **Location page**: tools are broken into **bay sections** instead of a bay column. Each section has a header, item count, who it's assigned to, an **Add** button that fills in the bay, and can be collapsed. Chips along the top jump to each bay. `1`, `#1`, `Bay 1` and `BAY No. 1` are grouped into the same section, and `S/V` becomes "Service vehicles"
- Add, edit and delete tools, with a status for each one (In service, Repair / warranty, Lost / stolen, Written off, Consumable)
- A change history for each tool and an activity log (imports plus edits; it records the user's email when the site sits behind Cloudflare Access)
- **Import Excel**: choose the workbook, tick the sheets you want, rename the site if needed, preview the rows, then import. There are three modes:
  - **Add new rows only** (default): rows that were already imported are skipped, so re-uploading the same or an updated workbook is safe
  - **Replace**: removes the previously imported rows for those sites and imports them again (manually added tools are kept)
  - **Append all**: imports every row, duplicates included
- **Export view**: downloads whatever is currently filtered as an .xlsx file

### How the parser reads the old workbook

- Header rows are found anywhere in a sheet, and repeated headers (new sections) are handled. Column names are matched loosely, so `QNTY`, `QTY` and `QUANTITY` all map to the same field.
- Text like `DESCRIPTION - SERVICE VEHICLE - S480-DLK` becomes the **section** tag on the rows below it.
- Group rows that hold only a bay or name (Kelmscott style) are carried down onto the rows beneath them.
- Trailing `'` characters (forced text) are removed. Dates are read as dd/mm/yyyy, and the original text is kept when it can't be parsed.
- Values in columns without a header go into **notes**.

## First-time setup

```bash
npm install
npx wrangler login

# 1. create the database, then paste the printed database_id into wrangler.jsonc
npx wrangler d1 create tooling-register

# 2. create the tables
npm run migrate:remote

# 3. deploy
npm run deploy
```

To deploy on every push to `main` instead, go to Cloudflare dashboard → Workers & Pages → Create → Import a repository, choose this repo, and use:

- Build command: *(leave empty)*
- Deploy command: `npx wrangler d1 migrations apply tooling-register --remote && npx wrangler deploy`

### Load the procurement data

Open the site, click **Import Excel**, choose `Tool_Register_2022.xlsx`, tick **Procurement S.A.** only (it is preselected when the register is empty), and click Import. You can add the other sites later the same way.

The same thing can be done from the command line:

```bash
TR_USER=aaron TR_PASS='your password' node scripts/import.mjs Tool_Register_2022.xlsx https://<your-worker-url> new "Procurement S.A."
```

## Logins and access

| Who | Can do |
|---|---|
| **Procurement** login | Everything: add, edit, delete, import, export, the activity log, and managing users |
| **Foreman** login | View, **add** tools, and change the **bay** and **status** of existing tools. Can't change any other field or delete. Can be limited to certain locations (this applies to their edits too) |
| Not signed in | View and export only |

- **First login:** the first time the site opens with no users, it asks you to create the first procurement login. Do this straight after deploying. To lock that step down further, add a secret named `SETUP_KEY` (Worker → Settings → Variables and Secrets); the setup form will then ask for it.
- **Serial check:** before a tool is added, or its serial changed, a confirmation step shows the serial one character per box and highlights letters that look like numbers (O/0, I/1, S/5, B/8, Z/2). It also warns if that serial is already in the register, and asks for confirmation if no serial was entered.
- **Adding people:** go to **Users → Add user**, choose Procurement or Foreman, optionally tick the locations a foreman can add to, and set a temporary password. They have to change it the first time they sign in.
- **Disabling or resetting:** edit a user to reset their password or untick **Account active**. Either change signs them out straight away.
- **Security details:** passwords are hashed with PBKDF2-SHA256 (100k iterations). Sessions are HttpOnly cookies that last 30 days. A username is locked for 15 minutes after 8 failed sign-ins. Every change is logged against the username that made it.
- **Free Workers plan:** if sign-in fails with a CPU limit error (1102), add a variable `PBKDF2_ITERATIONS` = `50000`. Existing passwords keep working because each hash stores its own iteration count.

### Extra lock-down (optional)

If even read-only access should stay inside the company, also put it behind **Cloudflare Access** (Zero Trust → Access → Applications → Self-hosted, pointed at the worker hostname, with a policy that allows the procurement team's emails). After that, edits and imports are logged against each person's email automatically. To use `scripts/import.mjs` against a protected site, create an Access service token and set `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`.

## Local development

```bash
npm run migrate:local
npm run dev            # http://localhost:8787
node scripts/test-parse.mjs Tool_Register_2022.xlsx "Procurement S.A."   # check what the parser sees
```

## Schema changes

Add a new numbered file in `migrations/` (for example `0002_add_cost.sql`). It is applied by `npm run migrate:remote`, or automatically by the deploy command above.
