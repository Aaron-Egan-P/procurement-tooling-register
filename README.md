# Procurement Tooling Register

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
node scripts/import.mjs Tool_Register_2022.xlsx https://<your-worker-url> new "Procurement S.A."
```

### Lock it down (recommended)

The app has no login of its own. Put it behind **Cloudflare Access** (Zero Trust → Access → Applications → Self-hosted, pointed at the worker hostname, with a policy that allows the procurement team's emails). After that, edits and imports are logged against each person's email automatically. To use `scripts/import.mjs` against a protected site, create an Access service token and set `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`.

## Local development

```bash
npm run migrate:local
npm run dev            # http://localhost:8787
node scripts/test-parse.mjs Tool_Register_2022.xlsx "Procurement S.A."   # check what the parser sees
```

## Schema changes

Add a new numbered file in `migrations/` (for example `0002_add_cost.sql`). It is applied by `npm run migrate:remote`, or automatically by the deploy command above.
