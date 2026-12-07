# netsuite-order-restlet

[![CI](https://github.com/devCMSS/netsuite-order-restlet/actions/workflows/ci.yml/badge.svg)](https://github.com/devCMSS/netsuite-order-restlet/actions/workflows/ci.yml)

The NetSuite side of a Magento/Shopify order sync, written in SuiteScript 2.1 as a SuiteCloud Development Framework (SDF) project. It covers idempotent order import through a RESTlet, fulfillment notifications through a transactional outbox, and inventory push through Map/Reduce.

> **Status: not deployed. Tested with mocks only.** I don't have a NetSuite account for this project. All behavior is verified by unit tests against hand-written mocks of the `N/*` modules. The SDF XML follows SDF conventions but has not been validated against an account (`suitecloud project:validate` was never run). Running it requires a NetSuite account with SuiteScript and REST Web Services enabled.

## Where it fits

The integration layer is a sibling Python project, [`ecommerce-erp-sync`](https://github.com/devCMSS/ecommerce-erp-sync), which runs on AWS Lambda. That project calls the RESTlet in this repo. This repo also calls back to it.

```mermaid
flowchart LR
    subgraph Storefronts
        M[Magento]
        S[Shopify]
    end
    subgraph AWS
        L[Lambda sync<br/>ecommerce-erp-sync]
        CB[Lambda callbacks<br/>fulfillment / inventory]
    end
    subgraph NetSuite["NetSuite (this repo)"]
        R[order_restlet.js<br/>RESTlet]
        SO[(Sales Order)]
        IF[(Item Fulfillment)]
        UE[fulfillment_ue.js<br/>User Event]
        OB[(customrecord_ecom_outbox)]
        MR1[outbox_dispatch_mr.js<br/>Map/Reduce]
        MR2[inventory_sync_mr.js<br/>Map/Reduce]
    end

    M -- order webhook --> L
    S -- order webhook --> L
    L -- POST order --> R
    R -- create / dedupe --> SO
    SO -. fulfilled in warehouse .-> IF
    IF -- afterSubmit create --> UE
    UE -- enqueue --> OB
    OB --> MR1
    MR1 -- signed POST --> CB
    MR2 -- signed POST batches --> CB
    CB --> M
    CB --> S
```

## Scripts

| Script | Type | Script id / deployment | Purpose | Governance notes |
|---|---|---|---|---|
| `order_restlet.js` | RESTlet | `customscript_ecom_order_restlet` / `customdeploy_ecom_order_restlet` | `POST` creates a sales order, idempotent on `externalId`. `GET` returns the sync status. | About 60 of 5,000 units per order, the same for any number of lines: 1 duplicate check, **1 search for all SKUs**, 1 customer search, 1 or 2 saves. Throws a retryable error if fewer than 300 units remain before the first write. |
| `fulfillment_ue.js` | User Event (afterSubmit, Item Fulfillment) | `customscript_ecom_fulfillment_ue` / `customdeploy_ecom_fulfillment_ue` | On **create** only, writes an `order.fulfilled` row to the outbox for storefront orders. No HTTP calls. | 5 of 1,000 units: 1 `lookupFields` and 1 custom record save. |
| `outbox_dispatch_mr.js` | Map/Reduce | `customscript_ecom_outbox_dispatch_mr` / `customdeploy_ecom_outbox_dispatch_mr` (every 15 min) | Sends due outbox rows as HMAC-signed POSTs and records SENT / FAILED / DEAD, with exponential backoff. | Each row is one `map` call: 12 of 1,000 units. The framework yields between rows. |
| `inventory_sync_mr.js` | Map/Reduce | `customscript_ecom_inventory_sync_mr` / `customdeploy_ecom_inventory_sync_mr` (hourly) | Pages the inventory search and pushes available quantity per SKU in signed batches. | `getInputData` reads 1,000 rows per page and stops early when units run low. Each batch is one `map` call (10 units). `retryCount: 2` for failed batches. |
| `lib/*` | Library modules | n/a | `validation`, `mapping`, `governance`, `logger`, `outbox`, `signed_http`, `constants` | `validation` and `mapping` are pure functions with no `N/*` calls, so they cost 0 units. |

SDF objects in `src/Objects/`:

- the four script records with their deployments and script parameters
- the custom record type `customrecord_ecom_outbox` with these fields:
  - event type
  - payload JSON
  - status
  - attempts
  - last error
  - next attempt
  - last HTTP code
- the transaction body field `custbody_source_channel`

## API contract

Endpoint: the RESTlet deployment URL (`/app/site/hosting/restlet.nl?script=customscript_ecom_order_restlet&deploy=customdeploy_ecom_order_restlet`). It uses token-based authentication (OAuth 1.0a) and requires the header `Content-Type: application/json`.

### `POST`: create order

```json
{
  "externalId": "SHOP-shopify-1001",
  "orderDate": "2026-03-15",
  "currency": "USD",
  "customer": { "email": "jane.doe@example.com", "firstName": "Jane", "lastName": "Doe" },
  "shipTo": {
    "name": "Jane Doe", "line1": "100 Main St", "line2": "Suite 5",
    "city": "Springfield", "state": "IL", "zip": "62701", "country": "US"
  },
  "items": [
    { "sku": "TSHIRT-RED-M", "quantity": 2, "unitPrice": 19.9 },
    { "sku": "MUG-BLUE", "quantity": 1, "unitPrice": 12.5 }
  ],
  "shippingCost": 7.95,
  "source": "shopify"
}
```

Responses (HTTP 200):

```json
{ "status": "created",   "internalId": 1042 }
{ "status": "duplicate", "internalId": 1042 }
{ "status": "error", "code": "VALIDATION", "message": "shippingCost must be a number >= 0; customer.email must be a valid email address" }
{ "status": "error", "code": "SKU_NOT_FOUND", "sku": "GHOST-SKU" }
```

### `GET ?externalId=SHOP-shopify-1001`: sync status

```json
{ "status": "found", "externalId": "SHOP-shopify-1001", "internalId": 1042,
  "tranId": "SO1042", "orderStatus": "pendingFulfillment", "channel": "shopify" }
{ "status": "not_found", "externalId": "SHOP-shopify-1001" }
```

### How errors map to HTTP

A RESTlet returns HTTP 200 for anything it returns, and a non-2xx status only when it throws. The caller must read `status`, not just the HTTP code:

| Outcome | HTTP | Body | Caller action |
|---|---|---|---|
| `created` / `duplicate` | 200 | as above | Done. `duplicate` counts as success, because the order already exists. |
| `VALIDATION` / `SKU_NOT_FOUND` | 200 | `status: "error"` | Don't retry. Fix the data or the item master, then resend. |
| Unexpected failure: record save error, low governance (`ECOM_GOVERNANCE_LOW`), misconfiguration, platform error | non-2xx (NetSuite error envelope `{"error":{"code","message"}}`) | thrown | Retry with backoff. Idempotency makes the retry safe. |

## Design decisions

**Idempotency on `externalId`.** Lambda retries, and storefront webhooks can be delivered more than once. The RESTlet checks for a sales order with the same `externalId` first and returns `duplicate` with its id if one exists. It also sets `externalid` on the sales order, so NetSuite itself rejects a second record if two concurrent requests both get past the check. The losing request catches the save error, checks again, and answers `duplicate` instead of failing. This race path is covered by a test.

**No side effects for rejected orders.** Validation runs before any `N/*` call. SKUs are resolved before the customer is found or created, so an order rejected with `SKU_NOT_FOUND` leaves no orphan customer behind.

**One search for all SKUs.** All distinct SKUs go into a single `inventoryitem` search, as one filter expression of OR-ed `itemid is X` clauses. That costs 10 units per order. One search per line would cost 10 units per line. Matching is case-insensitive, like NetSuite's `is` operator. Orders are capped at 200 lines, which keeps the search, and the request, bounded.

**Outbox instead of HTTP in the User Event.** The UE only writes a `customrecord_ecom_outbox` row. Calling HTTP from inside `afterSubmit` has three problems:
- It makes warehouse users wait on a remote endpoint.
- It spends the UE's shared 1,000-unit budget.
- It leaves a failed call nowhere to go except a log line.

The outbox row is written after the fulfillment commits, so a notification never describes a rolled-back fulfillment. The dispatcher retries with exponential backoff: 5, 10, 20 minutes and so on, capped at 6 h. A payload rejection (400/404/410/422), or reaching max attempts, moves a row to `DEAD`, where it stays visible for an operator. The event key (`order.fulfilled:IF-<id>`) is the row's `externalid`, so the same event cannot be enqueued twice.

**At-least-once delivery, signed.** If the dispatcher stops between a successful POST and the row update, that row is sent again on the next run. The receiver de-duplicates on `X-Idempotency-Key`. Every request carries these headers:

```
X-ERP-Timestamp: <unix seconds>
X-ERP-Signature: sha256=<lowercase hex HMAC-SHA256 of "<timestamp>.<raw body>">
X-Idempotency-Key: order.fulfilled:IF-3001   (inventory: inventory:<runId>:<batch>)
```

The HMAC key is an **API Secret** (Setup > Company > API Secrets), resolved through `N/crypto.createSecretKey({ secret })`. The script parameter holds only the secret's script id, never the value.

**Governance.**
- Each script documents its unit cost in its header.
- `lib/governance.js` wraps `runtime.getCurrentScript().getRemainingUsage()`.
- The RESTlet cannot reschedule, so it fails fast with a retryable error before writing anything.
- Map/Reduce yields automatically between `map` calls. The only long loop, the paging in `inventory_sync_mr.getInputData`, checks its budget before each page.
- The governance module's header has notes on how a scheduled script would reschedule itself with `N/task`.

**Logging.** `lib/logger.js` adds a scope prefix to each entry and serializes objects. It truncates details to the 3,999-character log limit and masks email addresses (`j***@example.com`), because execution logs are readable by more roles than customer records.

## Project layout

```
src/
  manifest.xml, deploy.xml
  FileCabinet/SuiteScripts/ecom-sync/
    order_restlet.js  fulfillment_ue.js  outbox_dispatch_mr.js  inventory_sync_mr.js
    lib/  constants.js  validation.js  mapping.js  governance.js  logger.js  outbox.js  signed_http.js
  Objects/
    customscript_ecom_*.xml  customrecord_ecom_outbox.xml  custbody_source_channel.xml
__mocks__/N/      hand-written mocks: record, search, https, crypto, encode, runtime, log, error
test/             Jest suites + helpers/amd.js (AMD loader for define())
```

## Deploying (not done; requires a NetSuite account)

> Not deployed: tested with mocks only. Requires a NetSuite account with SuiteScript and REST Web Services enabled. Token-based authentication is also needed for the RESTlet caller.

```bash
npm install -g @oracle/suitecloud-cli
suitecloud account:setup            # authenticate to a sandbox first
suitecloud project:validate --server
suitecloud project:deploy
```

After deploying, do these steps manually. SDF does not cover them, or they are specific to each account:

1. Create two API Secrets, `custsecret_ecom_callback_hmac` and `custsecret_ecom_inventory_hmac`, and restrict them to the two Map/Reduce scripts.
2. On the script deployments, set:
   - the callback and inventory URLs
   - the currency map (`{"USD":"1"}` → your currency internal ids)
   - the subsidiary (OneWorld only)
   - the ship method
3. Assign your integration role to the RESTlet deployment. It ships with no audience. Then create the integration record and access token for the Lambda caller.
4. Give the roles that create fulfillments permission to create **E-commerce Outbox** records. The custom record uses a permission list.

Known limitations to check in a real account:
- New customers get the order currency, but an existing customer must already allow it.
- Matrix child items may expose `itemid` as `parent : child`.
- The inventory push is a full snapshot. A delta based on last-modified date would be the next step.

## Testing

No NetSuite runtime is involved. SuiteScript files are AMD modules (`define([...], factory)`). The loader in `test/helpers/amd.js` installs a temporary `define`, requires each file so Jest still instruments it for coverage, and resolves its dependencies: `N/*` goes to `__mocks__/N` (via `moduleNameMapper`), and `./lib/*` is loaded recursively.

The mocks are hand-written, not `@oracle/suitecloud-unit-testing`. They are small and keep state that tests can inspect:
- records keep the values they were given and their committed sublist lines
- searches record their filters and serve programmable results, including `runPaged`
- `N/crypto` computes real HMACs with Node's `crypto`, so tests check signatures against an independent computation

```bash
npm install
npm test               # 7 suites, 93 tests
npm run test:coverage  # about 98% statements
npm run lint           # ESLint 10 + eslint-plugin-suitescript
```

The tests cover:
- validation rules
- customer find-or-create
- single-search SKU resolution
- `SKU_NOT_FOUND` with no side effects
- duplicate and race-on-save idempotency
- sales order header, lines and ship-address subrecord
- the UE enqueuing only on create, and skipping non-storefront and transfer-order fulfillments
- dispatch success, 5xx backoff, network errors, dead-lettering, and the HMAC header
- inventory paging and batching, batch-size clamping, the governance guard, map retry semantics, and summaries

## License

MIT. See [LICENSE](LICENSE).
