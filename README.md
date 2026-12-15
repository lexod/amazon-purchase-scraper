# Amazon Purchase Scraper

Local TypeScript/Playwright utility for exporting US personal Amazon orders within an inclusive date range, filtering by card and product category, and converting JSON reports to item-level CSV files. Uses the English Amazon UI and USD.

## Requirements and setup

- Node.js ^26.15 and pnpm ^12.29
- Amazon account with access to Your Orders

```sh
pnpm install
npx playwright install chromium
pnpm run check
```

For an existing installation, replace the updated source files and this README. No new dependencies are required for schema version 2. Keep your existing `.amazon-profile/` directory if you want to reuse your session.

## Export orders

First run (manual login and MFA in Chromium, then press Enter in the terminal):

```sh
pnpm run export -- --from=2026-01-01 --to=2026-12-14 --login
```

Subsequent runs can omit `--login` while the session remains valid.

```sh
pnpm run export -- --from=2026-01-01 --to=2026-12-14 --card=1234,5678 --exclude-card=9999 --category=electronics,automotive --exclude-category=groceries
```

| Argument | Required | Description |
| --- | --- | --- |
| `--from` | Yes | Inclusive start date, YYYY-MM-DD |
| `--to` | Yes | Inclusive end date, YYYY-MM-DD |
| `--login` | No | Pause for manual authentication |
| `--card` | No | Last four digits of one or more cards to include; repeat or comma-separate |
| `--exclude-card` | No | Last four digits of one or more cards to exclude; repeat or comma-separate |
| `--allow-unverified-card` | No | When card filters are set but payment method cannot be scraped, log a warning and keep the order instead of excluding it |
| `--category` | No | One or more categories to include; repeat or comma-separate |
| `--exclude-category` | No | One or more categories to exclude; repeat or comma-separate |
| `--list-only` | No | Scrape the orders list, write `output/orders-list-…json`, and exit without opening order details |
| `--orders-list` | No | Path to an `orders-list-…json` file; skip listing and run the detail pass from that source (resume after a failed details run) |
| `--verbose` | No | Print full progress logs (default: warnings and errors only) |

Example with repeated arguments:

```sh
pnpm run export -- --from=2026-01-01 --to=2026-12-14 --card=1234 --exclude-card=9999 --exclude-card=8888 --category=electronics --category=household --verbose
```

Filters use OR within each group and AND between groups. A matching order must use at least one included card (when `--card` is set), must not use any excluded card (when `--exclude-card` is set), and must contain at least one included (and not excluded) category item when category filters are supplied. Omitted filters impose no restriction. Orders with unverified card details are excluded and warned about when either card filter is active, unless `--allow-unverified-card` is set (then they are kept with a warning). Split payments are matched by card presence, not the amount charged to that card — an order is dropped if any of its payment methods appear in `--exclude-card`. Unresolved item prices or tax allocation produce a warning but do not drop the order.

### Orders list checkpoint

Every listing pass writes (and updates) `output/orders-list-{from}-{to}-{timestamp}.json` with in-range order ids/dates/totals before details run. Use that file to retry details without re-paging Your Orders:

```sh
# List only
pnpm run export -- --from=2026-01-01 --to=2026-12-14 --list-only --verbose

# Details from a saved list (same filters as a normal run)
pnpm run export -- --from=2026-01-01 --to=2026-12-14 --orders-list=output/orders-list-2026-01-01-2026-12-14-….json --exclude-card=9220 --allow-unverified-card --verbose
```

Do not pass `--list-only` and `--orders-list` together. Full export JSON still goes to `output/orders-{from}-{to}-{timestamp}.json` and references the list path in `ordersList` when available.

### Logging

By default the exporter prints only **WARN** and **ERR** lines. Pass `--verbose` for full progress (listing, pagination, per-order payments, item categories, skips, and keeps).

Log lines look like:

```text
[2026-12-15T00:34:00.123Z] WARN export   warn: price/tax unresolved (...)
[2026-12-15T00:34:06.103Z] OK   export   keep total=5911c matchingTotal=nullc
```

Levels: `INFO` (cyan), `OK` (green), `SKIP` (yellow), `WARN` (magenta), `ERR` (red). Timestamps are ISO-8601 in brackets. ANSI colors are enabled when stdout is a TTY.

### Categories

Categories are inferred from product **titles** using keyword lists, not Amazon's official taxonomy. Defaults live in `taxonomies.json`. Optional local overrides go in `taxonomies.override.json` (gitignored). At load time the two files are **merged**: keyword arrays are concatenated and deduped per category; overrides may also add new category names. Category order follows `taxonomies.json`, then any new keys from the override. The first matching category wins. Arguments to `--category` / `--exclude-category` are case-insensitive. Unrecognized filter names match nothing. `unknown` is the fallback when no keyword matches.

| Category | Meaning |
| --- | --- |
| `automotive` | Vehicle parts, fluids, and car accessories |
| `groceries` | Food and pantry goods |
| `electronics` | Computing, audio, and gadget accessories |
| `household` | Cleaning, kitchen, and home supplies |
| `pet` | Pet supplies |
| `clothing` | Apparel and footwear |
| `beauty` | Personal care and cosmetics |
| `unknown` | Fallback when no rule matches |

Example override (`taxonomies.override.json`):

```json
{
  "automotive": ["headlights", "beams"],
  "electronics": ["usb", "cable"]
}
```

That adds those keywords to the existing lists (it does not replace them). Edit `taxonomies.json` for shared defaults; keep personal tweaks in the override file. Misclassified titles follow whatever keywords are present after the merge.

## JSON output

Each run writes a new file: `output/orders-<from>-<to>-<timestamp>.json` (UTC ISO timestamp with `:` replaced by `-` for filesystem safety). Rerunning the same range does not overwrite earlier reports. On disk the JSON is a single line; the example below is pretty-printed for reading. Order objects list `matchingItems` before `items`. The script does not generate CSV automatically.

Example (illustrative values):

```json
{
  "schemaVersion": 3,
  "currency": "USD",
  "stats": {
    "from": "2026-01-01",
    "to": "2026-12-14",
    "orderCount": 1,
    "totalSpend": 107.00,
    "refunds": 0,
    "matchingItemsTotal": 107.00
  },
  "filters": { "cards": ["1234"], "excludedCards": ["9999"], "categories": ["electronics"], "excludedCategories": ["groceries"] },
  "complete": true,
  "warnings": [],
  "orders": [
    {
      "id": "111-1234567-1234567",
      "date": "2026-06-15",
      "total": 107.00,
      "refunds": 0,
      "netTotal": 107.00,
      "subtotal": 100.00,
      "taxes": 7.00,
      "shipping": 0.00,
      "discounts": null,
      "paymentMethods": ["1234"],
      "matchingItemsTotal": 107.00,
      "matchingItems": [
        { "name": "USB Monitor", "asin": "B012345678", "quantity": 1, "unitPrice": 100.00, "price": 100.00, "category": "electronics", "refunded": false, "estimatedTax": 7.00, "estimatedTotal": 107.00 }
      ],
      "items": [
        { "name": "USB Monitor", "asin": "B012345678", "quantity": 1, "unitPrice": 100.00, "price": 100.00, "category": "electronics", "refunded": false, "estimatedTax": 7.00, "estimatedTotal": 107.00 }
      ]
    }
  ]
}
```

- `total`: Amazon Grand Total (original charge). `refunds`: sum of Refund Total lines on the detail page. `netTotal`: `max(0, total - refunds)`.
- `stats.totalSpend`: sum of `netTotal` (refund-adjusted). `stats.refunds`: sum of order `refunds`.
- `stats.matchingItemsTotal`: sum of matching line totals after refund handling (see below).
- `items`: all parsed product lines in an included order; `matchingItems`: category-matching subset (all items when no category filter is supplied).
- `refunded`: true when the item row shows return/refund status text.
- `unitPrice`: per-unit price; `price`: line price (unit price × quantity).
- Monetary values in JSON are USD, not integer cents. Missing amounts are `null`, not zero. Totals become `null` if any contributing amount is unknown.
- `complete` means no warnings were recorded, not independently verified completeness. Warnings may accompany partial exports and a nonzero exit code.

### Refunds

Parsed from order-detail labels such as **Refund Total**. Behavior:

1. **Item marked refunded** — excluded from `matchingItemsTotal` (line still listed with `refunded: true`).
2. **Fully refunded order** (`refunds >= total`) — `netTotal` and `matchingItemsTotal` are `0`.
3. **Partial refund with no item-level flags** — `matchingItemsTotal` is scaled by `(total - refunds) / total` and a warning is recorded.

Refund timing and Amazon’s display can lag; validate against your card statement for accounting use.

### Estimated taxes

Item tax = order tax × item line price / order subtotal. Allocation uses integer cents and distributes rounding differences so item taxes reconcile to order tax. Allocation requires known prices and a reconciled subtotal; otherwise item taxes and totals remain `null`. Missing quantities may be inferred as one when a unit price is present. Tax estimates may be inaccurate for mixed taxable and tax-exempt goods. Shipping and promotions are not allocated to individual items; refunds are handled at order/item level as above.

## Export and flatten in one step

`export-csv` runs the exporter, then flattens the JSON file from that run (even if export exits nonzero due to warnings). Pass the same flags as `export`. Add `--all-items` to flatten every parsed line instead of only `matchingItems`.

```sh
pnpm run export-csv -- --from=2026-11-01 --to=2026-12-14 --card=4710,0133 --category=electronics,automotive --verbose
pnpm run export-csv -- --from=2026-11-01 --to=2026-12-14 --card=4710 --all-items
```

## Convert JSON to CSV

No browser or Amazon session is required. The input must be a schema-version-2 or 3 JSON report.

```sh
pnpm run flatten -- --input=output/orders-2026-01-01-2026-12-14-2026-12-15T00-34-20Z.json
```

Default output: same path with `.items.csv` instead of `.json`.

```sh
pnpm run flatten -- --input=output/orders-2026-01-01-2026-12-14-2026-12-15T00-34-20Z.json --output=output/purchases.csv
```

By default, only `matchingItems` are exported. To include all parsed items in matching orders:

```sh
pnpm run flatten -- --input=output/orders-2026-01-01-2026-12-14-2026-12-15T00-34-20Z.json --all-items
```

CSV columns:

| Column | Meaning |
| --- | --- |
| order_id | Parent order identifier |
| order_date | Purchase date |
| payment_methods | Card last four digits, separated by `\|` |
| order_total | Parent Grand Total (repeated per line) |
| order_refunds | Parent refund total |
| order_net_total | Parent net total after refunds |
| asin | Product identifier |
| item_name | Product title |
| category | Inferred category |
| quantity | Units in product line |
| unit_price | Price per unit |
| item_price | Extended line price |
| refunded | Whether the line showed return/refund status |
| estimated_tax | Allocated line tax |
| estimated_total | Line price plus estimated tax |

Each parsed product line is one row, even when quantity exceeds one. Missing values are blank. Sum `estimated_total` for item-level reporting, not `order_total`, which repeats. Import payment methods as text to preserve leading zeros. CSV strings receive formula-injection protection. Inspect JSON warnings before converting: the converter does not reject incomplete exports.

## Project files

- `src/export.ts`: CLI, browser navigation, extraction, filters and JSON export.
- `src/model.ts`: types, money parsing, taxonomy load/merge, tax allocation and serialization.
- `src/flatten.ts`: standalone JSON-to-CSV CLI.
- `src/pipeline.ts`: runs export then flatten (`export-csv`).
- `taxonomies.json`: default category keyword lists (committed).
- `taxonomies.override.json`: local keyword overrides (gitignored).
- `package.json`: export, flatten, export-csv and check commands.
- `tsconfig.json`: TypeScript configuration.

## Security and troubleshooting

The script uses a persistent local Chromium profile, manual login, navigation throttling and authentication/CAPTCHA checks. Do not commit or share `.amazon-profile/` or `output/`. The profile contains sensitive session credentials; exports contain private purchase information. Sign out of Amazon and delete the profile when no longer needed. Deleting the local profile alone does not invalidate a server-side session. Review applicable Amazon terms before running automation.

If authentication expires, rerun with `--login`. CAPTCHA / sign-in challenges are handled **whenever they appear** (listing, order details, or after navigation): the exporter detects common Amazon challenge pages and pauses for **120 seconds** (countdown in the terminal) so you can solve them in Chromium; press Enter when done. If the expected page still does not load, it retries a few times, then skips that step with a warning instead of always aborting the whole run. If selectors fail or no orders are parsed unexpectedly, inspect the current Amazon markup and adjust `src/export.ts`. Run a small unfiltered date range first (add `--verbose` to see skip reasons), compare order counts, prices and payment methods against Amazon, then enable filters. Review `warnings` and `complete` even if a JSON file exists. Run `pnpm audit` and `pnpm run check` as part of maintenance.

## Limitations

DOM selectors, pagination and payment labels can change. Missing items or misclassified products can affect filtering and totals. Archived orders, digital purchases, exact split-payment allocation and official Amazon categories are not explicitly supported. Partial refunds without per-item status are only scaled proportionally. The report is not a substitute for invoices or verified accounting records.
