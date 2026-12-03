# ConnectWise Manage MCP Server

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)

**Let your AI assistant work directly with ConnectWise Manage.** Search tickets, log time, look up companies and contacts, manage projects — through natural conversation instead of clicking through the CWM interface.

This is a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that gives Claude (or any MCP-compatible AI) 84 tools covering the daily operations ConnectWise Manage shops depend on. Works with both **cloud-hosted and self-hosted** CWM instances — just point it at your server.

> **Part of the [MSP Claude Plugins](https://github.com/wyre-technology/msp-claude-plugins) ecosystem** — a growing suite of AI integrations for the MSP stack including [Autotask](https://github.com/wyre-technology/autotask-mcp), [Datto RMM](https://github.com/wyre-technology/datto-rmm-mcp), [IT Glue](https://github.com/wyre-technology/itglue-mcp), [HaloPSA](https://github.com/wyre-technology/halopsa-mcp), [NinjaOne](https://github.com/wyre-technology/ninjaone-mcp), [Huntress](https://github.com/wyre-technology/huntress-mcp), and more. Built by MSPs, for MSPs.

## One-Click Deployment

[![Deploy to DO](https://www.deploytodo.com/do-btn-blue.svg)](https://cloud.digitalocean.com/apps/new?repo=https://github.com/WYRE-AI/connectwise-manage-mcp/tree/main)

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/WYRE-AI/connectwise-manage-mcp)

> **Note on registry auth:** This server depends only on public npm packages, so the Cloudflare and DigitalOcean cloud builders install its dependencies anonymously — no token is required for one-click deploy. (If a future release adds a private `@wyre-ai/*` dependency, you would supply a GitHub PAT with `read:packages` as a build variable — `NODE_AUTH_TOKEN` for Cloudflare Workers, a build-time `GITHUB_TOKEN` secret for DigitalOcean.)
>
> **Installing the published package:** The released package is published to the [GitHub Packages](https://github.com/WYRE-AI/connectwise-manage-mcp/pkgs/npm/connectwise-manage-mcp) npm registry, which requires authentication on every install (even for public packages). To install it, authenticate npm to `npm.pkg.github.com` with a GitHub PAT that has `read:packages`:
>
> ```bash
> export NODE_AUTH_TOKEN=$(gh auth token)
> npm install @wyre-ai/connectwise-manage-mcp
> ```

For deploying to **Azure Container Apps** with Entra ID OAuth 2.1, see [AZURE_ACA_DEPLOYMENT.md](AZURE_ACA_DEPLOYMENT.md).

## Configuration

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `CW_MANAGE_COMPANY_ID` | For stdio and `AUTH_MODE=env` | Your ConnectWise company identifier |
| `CW_MANAGE_PUBLIC_KEY` | For stdio and `AUTH_MODE=env` | API member public key |
| `CW_MANAGE_PRIVATE_KEY` | For stdio and `AUTH_MODE=env` | API member private key |
| `CW_MANAGE_CLIENT_ID` | For stdio and `AUTH_MODE=env` | Client ID from [ConnectWise Developer Portal](https://developer.connectwise.com/) |
| `CW_MANAGE_URL` | No | API base URL (see below) |
| `CW_MANAGE_REJECT_UNAUTHORIZED` | No | Set to `false` for self-signed certs (default: `true`) |
| `MCP_TRANSPORT` | No | `stdio` (default) or `http` |
| `MCP_HTTP_PORT` | No | HTTP port (default: `8080`) |
| `MCP_HTTP_HOST` | No | Bind address when `MCP_TRANSPORT=http`. Defaults to `127.0.0.1`. A configured `CONDUIT_S2S_SECRET` honors this value. The container image sets `0.0.0.0`. |
| `CONDUIT_S2S_SECRET` | Yes for HTTP | Service-to-service secret. The HTTP server logs an error and exits non-zero when this is empty or a known placeholder (`changeme`, `secret`, `your-s2s-secret`, `replace-me`, and similar). Compose will not start when it is unset. Never commit a real value. Leave it empty in `.env.example`. |
| `MCP_ALLOW_INSECURE_DEV` | No | Set to `1` only for local development to start HTTP without `CONDUIT_S2S_SECRET`. The process logs a warning, does not enforce `X-Gateway-S2S`, and listens on `127.0.0.1` only (a wider `MCP_HTTP_HOST` is overridden). A placeholder secret is still refused. |
| `AUTH_MODE` | No | `env` (default) or `gateway`. Gateway mode requires `X-CW-Company-Id`, `X-CW-Public-Key`, `X-CW-Private-Key`, and `X-CW-Client-Id` on each `/mcp` request. `env` uses `CW_MANAGE_*` after S2S auth succeeds. |

`/health` stays unauthenticated and does not read ConnectWise credentials. The stdio transport does not use `CONDUIT_S2S_SECRET`.

### HTTP authentication

With `MCP_TRANSPORT=http` and `CONDUIT_S2S_SECRET` set, every `/mcp` request must include `X-Gateway-S2S`. The header value is:

```text
t=<unix seconds>,v1=<hex hmac-sha256>
```

`v1` is HMAC-SHA256 (hex, lowercase) of the ASCII string `t=<unix seconds>`, keyed with `CONDUIT_S2S_SECRET`. The timestamp must be within 300 seconds of the server clock. A missing or invalid header returns 401. The process never writes the secret to logs.

```text
X-Gateway-S2S: t=1710000000,v1=<hmac-sha256("t=1710000000")>
```

In `AUTH_MODE=gateway`, `/mcp` also requires `X-CW-Company-Id`, `X-CW-Public-Key`, `X-CW-Private-Key`, and `X-CW-Client-Id` (`X-CW-URL` is optional). Those headers are the credential source for that request. A request missing any required header returns 401.

Entra OAuth discovery routes stay available when `MCP_OAUTH_ENABLED=true`. `POST /mcp` still requires a valid `X-Gateway-S2S` header when the secret is set.

### PII masking (`PII_MODE=on`)

Hides person PII from the model. Node transports only (stdio and Node HTTP, not the Worker).

- **Out:** names, email addresses, phone numbers, street address lines, and IP/MAC addresses in a tool result become tokens such as `<PERSON_ab12cd34ef>`. Ids, company names, config names, statuses and dates stay readable.
- **In:** tokens in a tool call's arguments (including `conditions` and JSON Patch values) are turned back into the real value before the call to ConnectWise. An unknown or expired token returns an error and nothing is sent.
- **How:** field rules for known ConnectWise fields (`src/pii/field-rules.ts`), a pattern scan for email, phone, IPv4 and MAC in any string, and an optional [Presidio](https://github.com/data-privacy-stack/presidio) analyzer for names in free text (`summary`, notes, descriptions, custom field values). If the analyzer is configured and fails, free-text fields are replaced with `[REDACTED: PII analyzer unavailable]`. They are never passed through unmasked.
- **Tokens:** `HMAC-SHA256(PII_KEY, type + value)`, so the same value always gives the same token. The token-to-value map is in memory per API member, with a TTL (`PII_TTL_SECONDS`). It is lost on restart. Claude must fetch the record again to get usable tokens.
- **Setup:** see `PII_*` in `.env.example`. For a Presidio sidecar, run `docker compose -f docker-compose.yml -f docker-compose.pii.yml up -d`. The analyzer has no authentication, so keep it on the private Compose network.

#### One-stack Docker deployment (test)

`docker-compose.stack.yml` runs everything as one stack: the MCP server, the Presidio analyzer, and a small signing proxy. The server's `/mcp` route requires a signed `X-Gateway-S2S` header that Claude clients cannot send. The proxy takes a per-user bearer token from Claude, adds that header plus the caller's name and access level, and forwards the request. Only the proxy publishes a port.

```bash
git clone https://github.com/NNewnhamTT/connectwise-manage-mcp && cd connectwise-manage-mcp
cp stack.env.example .env        # fill in CW_MANAGE_*, CONDUIT_S2S_SECRET, PROXY_USERS, PII_KEY
docker compose -f docker-compose.stack.yml up -d --build
docker compose -f docker-compose.stack.yml ps       # wait for all three to be healthy
curl http://localhost:8081/health
```

Connect Claude Code (set `PROXY_BIND=0.0.0.0` in `.env` first if Claude runs on another machine):

```bash
claude mcp add --transport http cw-pii http://<host>:8081/mcp --header "Authorization: Bearer <your own token from PROXY_USERS>"
```

The proxy speaks plain HTTP. Use a trusted network, a VPN or an SSH tunnel. Use a test tenant or a read-only API member while testing.

#### Users, audit log and tool policy

Three opt-in controls. The Docker stack turns them on. Without them the server behaves as upstream.

- **Who is calling.** `PROXY_USERS` on the proxy lists one entry per person: `name:token[:role]`, separated by `;`. Each person sends their own token. The proxy sets `X-Mcp-User` and `X-Mcp-Role` itself and removes any `X-Mcp-*` header the client sent. The server trusts those headers only when `X-Gateway-S2S` verified, because only the proxy holds that secret. With Entra OAuth, the validated `upn` is the name, and the app roles `CWM.Write` and `CWM.Admin` set write and admin access.
- **Audit log (`MCP_AUDIT=on`).** One JSON line per tool call on stderr (`docker logs cw-manage-mcp`): time, request id, user, role, tool, tool class, status (`ok`, `error`, `denied`), duration and response size. Arguments are summarized: numbers and booleans as they are, strings as a length only, plus any PII tokens found. It never holds a real name, a string value or a response body. Query it by user and tool, for example `docker logs cw-manage-mcp | grep '"user":"alice"'`.
- **Access policy (`MCP_POLICY`).** `read` allows `cw_get_`, `cw_search_` and `cw_list_` tools plus `cw_test_connection`. `write` adds every other tool except delete. `admin` adds `cw_delete_*`. A tool whose name matches none of these patterns counts as write, so a tool added upstream later is blocked at `read` until classified. A person's role overrides the default in either direction. A blocked call returns an error, never reaches ConnectWise, and is logged as `denied`. The Docker stack defaults to `read`, so writes are off until you raise `MCP_POLICY` or give a person a role.

#### Write policy (`MCP_WRITE_POLICY_FILE`)

The access policy only says whether a caller may write. A write policy narrows what may be written. It is a JSON file (example: `deploy/write-policy/write-policy.example.json`). Set `MCP_WRITE_POLICY_FILE=/etc/cw-mcp/write-policy.json` in the Docker stack, with the file in `deploy/write-policy/`. Unset, the server behaves as before.

- **Default deny.** With a file set, every write or destructive tool not listed under `tools` is refused, whoever calls it and whatever their role. Read tools are untouched. `exemptUsers` (empty by default) skip the policy.
- **Rules per tool**, checked on the arguments before anything is sent to ConnectWise:
  - `require`: `{arg: value}`. Refuse if the argument is set to anything else. Add it when missing.
  - `denyTrue`: `[arg]`. Refuse if the argument is true. Adds nothing, so it cannot overwrite state. Use it for fields such as `customerUpdatedFlag`, where forcing `false` could hide a real customer update.
  - `denyArgs`, `requireArgs`: refuse if the argument is set, or missing.
  - `allowValues`: `{arg: [values]}`. Refuse any other value (for example `boardId`, `statusId`).
  - `patch`: for JSON Patch tools such as `cw_update_ticket`. Only the listed `allowPaths` (exact, case-sensitive) and `allowOps` (default `replace`) pass, and `allowValues` limits a path to listed values. A path not listed, such as `automaticEmailContactFlag` or `board/id`, is refused.
- A refused call returns an error, never reaches ConnectWise, and is logged as `denied` with a reason such as `rule:cw_update_ticket:patch-path:board/id`. Values the policy added are logged by name (`injected`). Patch paths (not values) show in the audit `args`.
- A bad or unreadable file stops the server. The error names the problem and never repeats the file content.
- Statuses and boards can send automatic email in ConnectWise. The server cannot see that setting. Put only statuses and boards you have checked in the lists.

By default all people share one ConnectWise API member, so ConnectWise's own audit trail shows that one member as the actor, and the server log is where the person is recorded. To use each person's own ConnectWise key instead, set `CW_CREDENTIALS=per-user` and list the keys in `CW_USER_KEYS`. See `cw-per-user-keys.md`. A person with no key is refused, with no fallback to the shared key.

#### HTTPS and Entra sign-in (Docker stack)

Instead of per-person tokens, people can sign in with Microsoft Entra ID. Set `PROXY_AUTH=entra` and `MCP_OAUTH_ENABLED=true` with the `AZURE_*` values. In this mode the proxy does no sign-in of its own. It passes the `Authorization` header through, forwards the five OAuth routes (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/register`, `/authorize`, `/token`), and adds the S2S header. The server validates the Entra token and names the user from it. Entra app roles set access: `CWM.Access` read, `CWM.Write` read and write, `CWM.Admin` also delete. One role per person is enough.

Sign-in needs an HTTPS address. `docker compose -f docker-compose.stack.yml --profile https up -d --build` adds Caddy with the Cloudflare DNS module, which gets its certificate through the DNS challenge, so no inbound port has to be open for the certificate. Portal steps, DNS and token setup, and troubleshooting are in `entra-setup-portal-steps.md`.

Limits:
- Claude cannot search for a real name or email it has never been shown. It can search with tokens it was given.
- Names in free text are found by an NLP model. Terse or lowercase text can be missed. Field-based masking is exact. Free-text masking is best effort.
- The ticket card (MCP Apps) is turned off while masking is on, because it would show real values.
- Anything written back to ConnectWise gets the real value. Claude can place a token in a note or field and the real text is stored.
- One process holds the token map. Running more than one replica needs a shared store (not built yet).

### API Base URL (`CW_MANAGE_URL`)

| Instance Type | URL |
|---------------|-----|
| Cloud (North America) | `https://api-na.myconnectwise.net` (default) |
| Cloud (Europe) | `https://api-eu.myconnectwise.net` |
| Cloud (Australia) | `https://api-au.myconnectwise.net` |
| **Self-hosted** | `https://cwm.yourcompany.com` |

For self-hosted instances, set `CW_MANAGE_URL` to your server's base URL. The server automatically appends `/v4_6_release/apis/3.0` unless the URL already contains that path.

If your self-hosted instance uses a self-signed certificate, also set `CW_MANAGE_REJECT_UNAUTHORIZED=false`.

### Getting Your API Keys

1. Log in to your ConnectWise Manage instance
2. Navigate to **System > Members > API Members**
3. Create a new API member with appropriate permissions
4. Generate API keys for the member
5. Get your Client ID from the [ConnectWise Developer Portal](https://developer.connectwise.com/)

## Available Tools

### Interactive Ticket Card (MCP Apps)

`cw_get_ticket` renders as an interactive card in MCP Apps hosts
(Claude Desktop/web) with an in-card "Add note" round-trip via
`cw_add_ticket_note` that always posts internal-only (`internalAnalysisFlag`)
notes; plain-JSON behavior is unchanged in other hosts. The card is neutral by
default and brandable via `window.__BRAND__` injection or `MCP_BRAND_*` env
vars (`MCP_BRAND_NAME`, `MCP_BRAND_LOGO_URL`, `MCP_BRAND_PRIMARY_COLOR`,
`MCP_BRAND_ACCENT_COLOR`, `MCP_BRAND_BG`, `MCP_BRAND_TEXT`) — no rebuild
needed.

### Tickets
- `cw_search_tickets` — Search service tickets with conditions
- `cw_get_ticket_count` — Count service tickets that match conditions (no ticket data returned)
- `cw_get_ticket_notes_count` — Count the notes on a ticket (no note text returned)
- `cw_get_ticket_documents` — List the documents (attachments) on a ticket, metadata only (no file content)
- `cw_get_ticket_documents_count` — Count the documents on a ticket (no list returned)
- `cw_get_ticket_configurations_count` — Count the configurations linked to a ticket (no list returned)
- `cw_get_ticket` — Get a ticket by ID
- `cw_get_ticket_configurations` — List configuration references associated with a service ticket (paged)
- `cw_update_ticket_configurations` — Add/remove ticket configuration associations in an ordered batch, reporting every outcome
- `cw_create_ticket` — Create a new service ticket. Optional `parentTicketId` (the same field `cw_get_ticket` returns) creates the ticket as a child of that parent.
- `cw_update_ticket` — Update a ticket (JSON Patch)
- `cw_get_ticket_notes` — Get all notes on a ticket (including child ticket notes)
- `cw_add_ticket_note` — Add a note to a ticket (discussion, internal, or resolution). **Nothing is emailed unless `processNotifications` is true.** `emailContactFlag`, `emailResourceFlag`, `emailCcFlag`, and `emailCc` are not ServiceNote fields and are not sent (posting them is a ConnectWise 400). A true flag only turns on `processNotifications`. Recipients come from the ticket `automaticEmailContactFlag`, `automaticEmailResourceFlag`, `automaticEmailCcFlag`, and `automaticEmailCc`. Optional `memberId` is sent as `member.id` and sets the author; omit it and Manage attributes the note to the API member. The create response reports `internalFlag` / `externalFlag` from the note type that was stored, so an internal note is not also reported as external.

### Companies
- `cw_search_companies` — Search companies
- `cw_get_company` — Get a company by ID
- `cw_create_company` — Create a new company
- `cw_update_company` — Update a company (JSON Patch)

### Contacts
- `cw_search_contacts` — Search contacts. Filter contact type with `typeName`, `typeId`, or `childConditions` (for example `types/name = "Primary"`). `types` / `types/name` in `conditions` is invalid and returns 400 `ApiFindCondition` because type is a child collection; the tool moves those clauses to `childConditions`. Contacts have `firstName` and `lastName`, not `name`. String values use double quotes (`firstName = "Ada"`); single quotes are accepted and rewritten.
- `cw_get_contact` — Get a contact by ID
- `cw_create_contact` — Create a new contact. Communication type names vary per tenant, so the email and phone types are resolved from `GET /company/communicationTypes` (`emailFlag` / `phoneFlag`, cached for 10 minutes per connection) instead of assuming "Email" / "Direct". Optional `emailTypeId`, `emailTypeName`, `phoneTypeId`, `phoneTypeName` override the lookup (an id wins over a name; an unknown name lists the available types).
- `cw_list_communication_types` — List the tenant's communication types (`GET /company/communicationTypes`) to find the ids for `cw_create_contact` and `cw_update_contact`
- `cw_update_contact` — Update a contact (JSON Patch on `PATCH /company/contacts/{id}`). Paths include `firstName`, `lastName`, `title`, `inactiveFlag`, `site`, `communicationItems` (email and phone; use `type: { id }` from `cw_list_communication_types`, since type names vary per tenant), and `customFields`. Contact types are not on this patch.
- `cw_update_contact_types` — Add or remove a contact type such as "Decision Maker" (`POST` / `DELETE /company/contacts/{id}/typeAssociations`). Adding a type the contact already has does not create a duplicate.

### Projects
- `cw_search_projects` — Search projects
- `cw_get_project` — Get a project by ID
- `cw_create_project` — Create a new project
- `cw_search_project_tickets` — Search tickets under a project
- `cw_get_project_ticket` — Get a specific project ticket by ID
- `cw_get_project_ticket_notes` — Get all notes on a project ticket (including child ticket notes)
- `cw_add_project_ticket_note` — Add a note to a project ticket (discussion, internal, or resolution). Email flags are not sent. Optional `memberId` sets the author (`member.id`).

Added 2026-12-02 to mirror the service ticket tools. **UNVERIFIED against a live Manage instance** (request shape unit-tested with a stubbed `fetch` only):
- `cw_update_project` — Update a project (JSON Patch on `PATCH /project/projects/{id}`)
- `cw_create_project_ticket` — Create a project ticket (`POST /project/tickets`; `projectId` required)
- `cw_update_project_ticket` — Update a project ticket (JSON Patch on `PATCH /project/tickets/{id}`)
- `cw_get_project_ticket_count` — Count project tickets that match conditions (optional `projectId`)
- `cw_get_project_ticket_notes_count` — Count notes on a project ticket (`allNotes/count`, falls back to `notes/count`)
- `cw_get_project_ticket_documents` / `cw_get_project_ticket_documents_count` — List or count document metadata via `/system/documents` filtered by `recordType='ProjectTicket'`
- `cw_get_project_ticket_configurations` / `cw_get_project_ticket_configurations_count` — List or count linked configurations
- `cw_update_project_ticket_configurations` — Add/remove configuration associations in an ordered batch
- `cw_upload_document` also accepts `recordType: "ProjectTicket"` (UNVERIFIED)

The deployed write policy is default-deny: the new write tools (`cw_update_project`, `cw_create_project_ticket`, `cw_update_project_ticket`, `cw_update_project_ticket_configurations`) stay blocked until they are added to the write policy file.

### Time Entries
- `cw_search_time_entries` — Search time entries
- `cw_get_time_entry` — Get a time entry by ID
- `cw_create_time_entry` — Create a new time entry. ConnectWise ignores the entry's `emailContactFlag`, `emailResourceFlag`, and `emailCcFlag` on create and copies the ticket's `automaticEmail*` flags instead. For service and project tickets, each email flag left false (the default) has its matching ticket flag turned off for the create and then restored. If that toggle fails, the entry is not created. `suppressTicketAutoEmail: false` turns the toggle off. See [Notes, time entries and customer email](#notes-time-entries-and-customer-email).
- `cw_update_time_entry` — Correct a time entry (JSON Patch on `PATCH /time/entries/{id}`). Use this to fix `actualHours` when a metered agreement rounds to 0.25.
- `cw_delete_time_entry` — Delete a time entry (`DELETE /time/entries/{id}`). Manage rejects deletes of entries that are already billed.

### Schedule Entries
- `cw_search_schedule_entries` — Search booked resource time
- `cw_list_schedule_types` — List schedule types (Service, Project, Sales, Meeting)
- `cw_list_schedule_statuses` — List schedule statuses (Tentative, Firm)
- `cw_create_schedule_entry` — Book resource time against a ticket, activity or project ticket
- `cw_update_schedule_entry` — Update a schedule entry (JSON Patch)

### Members
- `cw_search_members` — Search members/technicians
- `cw_get_member` — Get a member by ID

### Configuration Items
- `cw_search_configurations` — Search configuration items (assets)
- `cw_get_configuration` — Get a configuration item by ID

### Service Reference Data
- `cw_list_boards` — List service boards
- `cw_list_priorities` — List ticket priorities
- `cw_list_statuses` — List statuses for a board

### Activities
- `cw_search_activities` — Search activities
- `cw_get_activity` — Get an activity by ID
- `cw_create_activity` — Create a new activity
- `cw_update_activity` — Update an activity (JSON Patch, `PATCH /sales/activities/{id}`)

### Agreements
- `cw_search_agreements` — Search agreements
- `cw_get_agreement` — Get an agreement by ID
- `cw_get_agreement_additions` — Get additions (line items) on an agreement
- `cw_update_agreement_addition` — Update an addition with JSON Patch (quantity, effectiveDate, cancelledDate, billCustomer, etc.); supports a `dryRun` preview that makes no write
- `cw_create_agreement_addition` — Create a new addition on an agreement
- `cw_search_agreement_recaps` — Search agreement billing recaps (used, remaining, overrun, next invoice)
- `cw_get_agreement_recap` — Get the billing recap for one agreement

### Invoices
- `cw_search_invoices` — Search invoices (CW `conditions`, `orderBy` e.g. `id desc`)
- `cw_get_invoice` — Get an invoice by ID
- `cw_update_invoice` — Update one invoice with JSON Patch (`PATCH /finance/invoices/{id}`); returns the updated invoice in the same shape as `cw_get_invoice`. Allowed paths (leading slash optional): `status/id` or `status` (`{ id }`), `attention`, `dueDate`, `date`, `reference`, `customerPO`, `internalNotes`, `billToCompany` and `billingSite` (each as `{ id }` or via `/id`; `billToSite` is accepted as an alias for Manage's `billingSite`). Manage invoices have no `billToContact` field — use `attention` for the contact name. Custom and payment fields are rejected before Manage is called. `dryRun: true` GETs the invoice, applies the patch in memory, and returns `{ dryRun: true, saved: false, preview }` with no write. No batch mode — loop over ids (concurrency 3–5) and report per invoice. Resolve billing status names to ids first; never guess an id. Manage 400/401/403/404/409 errors pass through; 429 is retried once, and 5xx is retried once only when every operation is replace (a PATCH that includes add or remove retries only on 429). Requires the API member's role to have **Finance › Invoices: Edit**.

### Procurement
- `cw_search_purchase_orders` — Search purchase orders
- `cw_get_purchase_order` — Get a purchase order by ID
- `cw_get_purchase_order_items` — Get the line items on a purchase order
- `cw_search_procurement_products` — Search procurement product items (SKUs placed on a ticket, project, order or opportunity)
- `cw_get_procurement_product` — Get a procurement product item by ID

### Sales Orders
- `cw_search_sales_orders` — Search sales orders
- `cw_get_sales_order` — Get a sales order by ID
- `cw_get_sales_order_products` — Get the product items on a sales order

### Opportunities
- `cw_search_opportunities` — Search opportunities
- `cw_get_opportunity` — Get an opportunity by ID
- `cw_create_opportunity` — Create an opportunity
- `cw_update_opportunity` — Update an opportunity (JSON Patch)
- `cw_search_opportunity_forecasts` — Search opportunity forecast lines
- `cw_search_opportunity_notes` — Search notes on an opportunity
- `cw_search_sales_stages` — List sales pipeline stages

### Documents
- `cw_upload_document` — Upload a file (base64, max 5 MB) to a ticket, company or activity (`POST /system/documents`; form fields per CW Swagger, live-tested on company and activity)

### Catalog (Products)
- `cw_search_catalog_items` — Search product catalog items
- `cw_get_catalog_item` — Get a catalog item by ID
- `cw_create_catalog_item` — Create a new catalog item
- `cw_update_catalog_item` — Update a catalog item (JSON Patch)
- `cw_list_catalog_categories` — List catalog categories
- `cw_list_catalog_subcategories` — List catalog subcategories
- `cw_list_manufacturers` — List manufacturers

### Procurement Inventory
Warehouse stock and Inventory Adjustments. An adjustment is the only supported way to change on-hand quantities through the API: create the header, add the lines, then close it to post.
- `cw_list_warehouses` — List inventory warehouses
- `cw_list_warehouse_bins` — List warehouse bins, optionally for one warehouse
- `cw_get_inventory_on_hand` — Report every item with non-zero on-hand per bin, negatives included, with unit cost and extended value
- `cw_list_adjustment_types` — List inventory adjustment types
- `cw_create_adjustment` — Create an adjustment header (moves no stock)
- `cw_add_adjustment_detail` — Add one signed adjustment line, with serial numbers for serialised items
- `cw_get_adjustment` — Get an adjustment header with all of its detail lines
- `cw_close_adjustment` — Post the adjustment. **Not reversible except by a counter-adjustment**

Two limits of the ConnectWise API are worth knowing before using these. There is no `summary` field on an adjustment: the free-text fields are `reason` (max 100 characters) and `notes`. And no endpoint exposes an average cost, so the `unitCost` reported by `cw_get_inventory_on_hand` is the catalog item's own `cost` field, which is the standing cost rather than the weighted average cost ConnectWise values the stock at.

### Health
- `cw_test_connection` — Test connection (hits `/system/info`)

### Notes, time entries and customer email

- **The ticket decides who gets emailed.** ConnectWise sends email to the recipients set by the ticket's Automatic Email flags: `automaticEmailContactFlag`, `automaticEmailResourceFlag`, `automaticEmailCcFlag`, and the `automaticEmailCc` addresses.
- **Time entries.** ConnectWise has no per-entry override for these emails. On create, it ignores the entry's `emailContactFlag`, `emailResourceFlag`, and `emailCcFlag`, copies the ticket's flags onto the new entry, and emails accordingly. To keep a recipient off the email, `cw_create_time_entry` turns that ticket flag off for the instant of the create and then turns it back on. This happens for every entry flag that is false (the default) where the ticket flag is on.
  - If the ticket can't be read or the flag can't be turned off (for example, the API member can't edit tickets), the entry is **not created**.
  - Turning the flags back on is retried: up to 3 attempts, 200 ms and then 600 ms apart, so a transient ConnectWise error does not leave them off.
  - If every attempt fails after the entry was created, the result is **not** an error, because the entry exists and must not be created again (an error result invites a retry, which would log the time twice). The first content item is a `WARNING` that the time entry WAS created, with its id, followed by one line per ticket flag left off. The entry JSON comes next. The last item is a JSON status block: `timeEntryCreated: true`, `timeEntryId`, `autoEmailRestoreFailed: true`, `ticketId`, `flagsLeftOff`, `restoreAttempts` and `restoreWith`. Until the flags are turned back on (`cw_update_ticket`, or `PATCH /project/tickets/{id}` for a project ticket), ConnectWise does not auto-email those recipients for that ticket.
  - The server also writes one error-level JSON line to stderr (`"event":"cw_time_entry_auto_email_restore_failed"`) with the ticket id and path, `flagsLeftOff`, `timeEntryCreated`, `timeEntryId`, the attempt count, the connection identity (API base URL + company id) and the sanitized ConnectWise error (status and reference id). It never contains keys or credentials.
  - If the create itself fails and the restore also fails, the result is an error that says creation failed or could not be confirmed (the POST may have reached ConnectWise before the error, so check ConnectWise for the entry before retrying) and names the flags left off, and the same log line is written with `timeEntryCreated: false` (meaning the create was not confirmed). The same retry and log apply when turning the flags off fails partway and they have to be put back.
  - Concurrent `cw_create_time_entry` calls on the same ticket are queued one at a time (read, toggle, post, restore), keyed by the ConnectWise connection (API base URL + company id) and the ticket. **This lock is in-process only:** it covers parallel calls within one stdio server, one Node HTTP server, or one Worker isolate. It does not coordinate across replicas, separate Worker isolates, or other tools and people editing the same ticket, so a create from elsewhere during the window can still be emailed. Creates on different tickets still run in parallel. **Run the HTTP server as a single replica** (for example Azure Container Apps `minReplicas = maxReplicas = 1`, as Conduit's sidecar is deployed) when concurrent creates on one ticket are possible. With more than one replica, or on Cloudflare Workers where requests can land in different isolates, two creates on the same ticket can interleave, so one entry can be posted after the other has turned the flags back on (that recipient is emailed), or one can read the other's "off" state as the original and leave the flags off.
  - During that brief window, other entries logged on the same ticket also miss auto-email. The ticket PATCH also updates the ticket's `lastUpdated`, and that can fire ticket-update workflow rules.
  - Pass `suppressTicketAutoEmail: false` to skip the toggle and keep ConnectWise's default behaviour. Entries charged to a charge code or an activity never touch a ticket.
- **Notes.** A ticket note emails only when `processNotifications` is true on the note **and** the matching ticket Automatic Email flag is on. `cw_add_ticket_note` sets `processNotifications` when you pass `emailContactFlag`, `emailResourceFlag`, or `emailCcFlag` as true, unless you set `processNotifications` yourself. Those flag names are never posted on the note itself.
- **No per-note recipients.** The ConnectWise note API can't take recipients or CC addresses for an individual note. To change who gets a note's email, change the ticket's Automatic Email flags and `automaticEmailCc` (for example with `cw_update_ticket`) before adding the note.

## Usage

### With Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "connectwise-manage": {
      "command": "npx",
      "args": ["@wyre-ai/connectwise-manage-mcp"],
      "env": {
        "CW_MANAGE_COMPANY_ID": "your-company-id",
        "CW_MANAGE_PUBLIC_KEY": "your-public-key",
        "CW_MANAGE_PRIVATE_KEY": "your-private-key",
        "CW_MANAGE_CLIENT_ID": "your-client-id"
      }
    }
  }
}
```

For a self-hosted instance:

```json
{
  "mcpServers": {
    "connectwise-manage": {
      "command": "npx",
      "args": ["@wyre-ai/connectwise-manage-mcp"],
      "env": {
        "CW_MANAGE_URL": "https://cwm.yourcompany.com",
        "CW_MANAGE_COMPANY_ID": "your-company-id",
        "CW_MANAGE_PUBLIC_KEY": "your-public-key",
        "CW_MANAGE_PRIVATE_KEY": "your-private-key",
        "CW_MANAGE_CLIENT_ID": "your-client-id",
        "CW_MANAGE_REJECT_UNAUTHORIZED": "false"
      }
    }
  }
}
```

### With Docker

The checked-in Compose service is gateway mode. It does not set `CW_MANAGE_*` and does not use `env_file`, so a project `.env` cannot inject static vendor credentials into the container. Compose still interpolates `CONDUIT_S2S_SECRET` and `LOG_LEVEL` from that file. The image listens on `0.0.0.0` inside the container; the published port is loopback.

```bash
CONDUIT_S2S_SECRET="$CONDUIT_S2S_SECRET" docker compose up -d
```

Generate the secret with `openssl rand -hex 32`. Compose refuses to start when `CONDUIT_S2S_SECRET` is unset. Every `/mcp` request must carry `X-Gateway-S2S` (see [HTTP authentication](#http-authentication)) plus the `X-CW-*` credential headers.

Single-tenant HTTP (`AUTH_MODE=env`) still requires the S2S secret, then uses `CW_MANAGE_*`:

```bash
docker run \
  -e CONDUIT_S2S_SECRET="$CONDUIT_S2S_SECRET" \
  -e AUTH_MODE=env \
  -e CW_MANAGE_COMPANY_ID=your-company-id \
  -e CW_MANAGE_PUBLIC_KEY=your-public-key \
  -e CW_MANAGE_PRIVATE_KEY=your-private-key \
  -e CW_MANAGE_CLIENT_ID=your-client-id \
  -p 127.0.0.1:8080:8080 \
  ghcr.io/wyre-ai/connectwise-manage-mcp:latest
```

`docker-compose.caddy.yml` is that single-tenant shape behind Caddy. It still requires `CONDUIT_S2S_SECRET`.

### HTTP Transport (Gateway Mode)

Run with HTTP transport for multi-tenant gateway deployments. The process exits until `CONDUIT_S2S_SECRET` is set:

```bash
CONDUIT_S2S_SECRET="$CONDUIT_S2S_SECRET" MCP_TRANSPORT=http AUTH_MODE=gateway node dist/index.js
```

Each `/mcp` request needs a valid `X-Gateway-S2S` header plus `X-CW-Company-Id`, `X-CW-Public-Key`, `X-CW-Private-Key`, and `X-CW-Client-Id` (`X-CW-URL` is optional).

Local HTTP without a secret is development-only. It binds `127.0.0.1` and logs a warning:

```bash
MCP_TRANSPORT=http MCP_ALLOW_INSECURE_DEV=1 npm start
```

## Development

```bash
# Install dependencies
npm install

# Build
npm run build

# Run in development (stdio)
npm run dev

# HTTP refuses to start until CONDUIT_S2S_SECRET is set
CONDUIT_S2S_SECRET="$CONDUIT_S2S_SECRET" MCP_TRANSPORT=http npm start

# Local HTTP only, without a service-to-service secret (always binds 127.0.0.1)
MCP_TRANSPORT=http MCP_ALLOW_INSECURE_DEV=1 npm start

# Type check
npm run typecheck

# Run tests
npm test
```

## IT Glue MCP in the same stack (profile `itglue`)

`docker-compose.stack.yml` can also run the TekTrendz IT Glue MCP fork
(`NNewnhamTT/itglue-mcp`, branch `tektrendz-hardening`) behind its own signing
proxy. It shares the Presidio container and, with HTTPS, the Caddy container.

1. Clone the fork next to this repo (or set `ITGLUE_REPO_PATH`) and check out
   `tektrendz-hardening`.
2. Fill the `ITGLUE_*` block of `.env` (see `stack.env.example`). It needs its
   own S2S secret, its own proxy tokens and an IT Glue API key.
3. `docker compose -f docker-compose.stack.yml --profile itglue up -d --build`.
   The IT Glue proxy listens on `ITGLUE_PROXY_PORT` (default 8082).
4. HTTPS: add `--profile https`, set `ITGLUE_HOSTNAME` (a second host name in
   the same Cloudflare zone) and `CADDY_CONFIG=Caddyfile.itglue`.
5. Entra: a separate app registration with roles `ITGM.Access`, `ITGM.Write` and
   `ITGM.Admin`. Follow `entra-setup-portal-steps.md` with those role names and
   the IT Glue host name, then set `ITGLUE_PROXY_AUTH=entra`,
   `ITGLUE_MCP_OAUTH_ENABLED=true` and the `ITGLUE_AZURE_*` values.

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

Apache-2.0

---

Built by [WYRE Technology](https://github.com/wyre-technology) — part of the [MSP Claude Plugins](https://github.com/wyre-technology/msp-claude-plugins) ecosystem
