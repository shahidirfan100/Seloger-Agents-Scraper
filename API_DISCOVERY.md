# SeLoger Agent Directory API Discovery

Research date: 2026-10-21. This file replaces the earlier browser-session findings.

Read this file first whenever the Actor fails. It records the verified request flow, the request profile matrix, and the diagnosis steps for each failure mode.

## Selected source

- Endpoint: `GET https://www.seloger.com/slr_idb/api/v4/intermediaries`
- Transport: direct HTTP with `impit` browser emulation. No browser, no JavaScript execution, no `datadome` cookie handling.
- Network: Apify residential proxy. Any residential country worked in testing; country pinning is optional. Direct requests from datacenter IPs return HTTP 403 with a DataDome challenge.
- Required request headers:
  - `accept: application/json`
  - `accept-language: fr-FR,fr;q=0.9`
  - `x-business-unit: 1`
- Impit generates `user-agent`, `sec-ch-ua*`, `sec-fetch-*`, `accept-encoding`, and the matching TLS/HTTP profile. Do not override them.
- No cookies, tokens, authorization headers, or `AppToken` are required for this endpoint.

## Query parameters

| Parameter | Value |
|---|---|
| `urlPath` | Annuaire path such as `/annuaire/paris-75000/`. This alone is enough. |
| `intermediaryTypes` | Repeated key with values `1`, `2`, `3`, `5`. This is the only supported directory filter. |
| `countPerPage` | Fixed page size. Verified `3`, `5`, `20`, and `100`. Internal to the Actor, fixed at `100`. |
| `page` | 1-based page number. |

`geoApiPlaceId` and `geoApiPlaceType` are optional. The API resolves the place from `urlPath` and returns it in `locality.place`.

## Supported filters and rejected parameters

The site's own annuaire request (from `_app` chunk `pages/_app-e3011e99704ed9e37d3b.js`) sends exactly:
`geoApiPlaceId`, `geoApiPlaceType`, `urlPath`, `intermediaryTypes`, `countPerPage`, `page`.

Only `urlPath` / place identifiers and `intermediaryTypes` change the result set. The following were tested against the live endpoint and are ignored (identical IDs, order, and count):

| Candidate | Test | Result |
|---|---|---|
| `projectType=1` / `projectType=2` | Both values | Ignored; identical results |
| `sort=rating`, `sort=name`, `sort=reviews`, `sort=relevance` | Live requests | Ignored; identical order |
| `sortBy=rating`, `sortBy=name`, `sortBy=reviews`, `sortBy=relevance`, `sortBy=NAME`, `sortBy=RATING_DESC` | Live requests | Ignored; identical order |
| `orderBy=rating`, `order=desc` | Live requests | Ignored |
| `query`, `searchTerm`, `name`, `q`, `keyword` | `agence` | Ignored; no search filter |
| `minRating=3`, `withReviews=true` | Live requests | Ignored |

`orderBy` exists only on the separate `/v2/reviews` and sold-list endpoints, not on the annuaire list. No client-side sorting is applied because it would break the source ranking and pagination semantics.

Verified `intermediaryTypes` effect for Paris: no type parameter and type `1` return 2207 rows; type `2` returns 850; types `1,2,3,5` return 3282. The API default is type `1`, so the Actor always sends the resolved type list explicitly.

## Verified response shape

Top-level keys: `robotsTag`, `breadCrumb`, `seoBlocks`, `seoContent`, `intermediaries`, `intermediariesCount`, `locality`, `redirectUrl`.

Each row in `intermediaries[]`: `intermediaryId`, `id`, `idRcu`, `origin`, `logo`, `intermediaryType`, `name`, `rating`, `properties`, `url`, `description`.

`properties` contains `sellCount`, `rentCount`, `soldCount`, `proSelectionCount`. `rating` contains `value` and `reviewsCount`. `locality.place` contains `id`, `type`, `name`, `postalCode`.

The Actor preserves the existing output field names and mapping.

## Pagination and redirects

- Offset is `(page - 1) * countPerPage`. Changing `countPerPage` between pages shifts the offset and repeats rows, so the Actor keeps it constant.
- Stop when a page returns fewer rows than `countPerPage`, when `results_wanted` is reached, or when a page returns no rows.
- Some valid-looking paths return `200` with `intermediariesCount: 0` and `redirectUrl: "/annuaire/paris-75000/"`. Example: `/annuaire/agences-immobilieres/paris-75000/`. The Actor follows `redirectUrl` up to three times before treating the result as empty.
- Verified: 100 rows on page 1 and page 4 for Paris, `intermediariesCount` 3281 with types `1,2,3,5`.

## Verified request profile matrix

Each profile was tested twice against the live endpoint through a fresh Apify residential session, page size 2.

| impit profile | Success | Result |
|---|---|---|
| `chrome` | 0/2 | 403 |
| `chrome100` to `chrome125` | 0/2 | 403 |
| `chrome131` | 1/2 | 403 then 200 |
| `chrome136` | 0/2 | 403 |
| `chrome142` | 2/2 | 200 |
| `chrome151` | 2/2 | 200 |
| `firefox`, `firefox128`, `firefox133`, `firefox135`, `firefox144` | 0/2 | 403 |
| `okhttp` | 2/2 | 200 |
| `okhttp3` | 0/2 | 403 |
| `okhttp4` | 1/2 | 200 then 403 |
| `okhttp5` | 0/2 | 403 |
| `ios18` | 2/2 | 200 |

Actor rotation order: `chrome151` -> `chrome142` -> `ios18` -> `okhttp` -> `okhttp4` -> `chrome131`.

A 403 is treated as a session/exit-reputation failure, not a permanent block. The Actor retries with the next profile and a new residential proxy session.

## Country matrix

Country pinning is not required. Tested with `chrome151`, then `chrome142`, then `ios18` if needed, each with a fresh residential session:

| Country | Result |
|---|---|
| `FR` | Success; 4/5 first-attempt successes with `chrome151` |
| Any country (no pin) | Success; 5/5 first-attempt successes with `chrome151` |
| `BE`, `CH`, `LU`, `GB`, `DE`, `ES` | Success; first attempt in the 1/1 check |
| `IT`, `US` | Success after profile rotation |

The Actor defaults to Apify residential proxy without a country pin to use the widest exit pool. Set `apifyProxyCountry` in `proxyConfiguration` only when a geographic pin is required.

## Rejected sources

| Candidate | Evidence | Decision |
|---|---|---|
| Direct HTTP from the development IP | 403 DataDome challenge for page and endpoint, every impit profile | Rejected without residential proxy |
| `api-seloger.svc.groupe-seloger.com` mobile API | `/api/v1/security/authenticate` and `/api/v1/locations/search` return 403 captcha JSON even with a locally signed `AppToken` JWT, `AppGuid`, and `okhttp`/`ios18` profiles through residential proxy | Rejected; no working response observed |
| Mobile app JWT flow (`SeLoger-Mobile-6.0`, HS256) | Same 403 challenge on authentication and data endpoints | Rejected |
| Patchright/Playwright headed or headless browser | Previously worked only under Xvfb with headed Chrome; slower, heavier, and unnecessary now | Removed |
| Next.js hydration data and static chunks | No `__NEXT_DATA__` in the delivered annuaire HTML; endpoint data is available directly | Not used |

Third-party actors reviewed (`noahadler/seloger-scraper`, `axlymxp/seloger-property-scraper`, `crawloop/seloger-scraper`) independently document the same access pattern: direct HTTP works with Apify residential proxy, while datacenter IPs are denied by DataDome. They do not expose a different annuaire endpoint.

## Failure diagnosis playbook

1. Read this file first.
2. Check the last logged profile and HTTP status.
3. `403` / DataDome challenge: the proxy exit or profile was rejected. Confirm the proxy is Apify `RESIDENTIAL`. Country pinning is optional; if a pinned country fails repeatedly, remove the pin or switch countries. The Actor already rotates profile plus proxy session on each retry.
4. `200` but no `intermediaries` array: inspect the logged response keys. The Actor reuses tolerant key lookups (`intermediaries`, `intermediariesList`, `results`, `items`, `data`) and logs the actual keys when none match.
5. `200` with `redirectUrl` and zero rows: the requested `urlPath` is not canonical. The Actor follows the redirect automatically.
6. Repeated rows across pages: the internal page size is fixed at `100`; do not introduce a variable page size, because it shifts the offset on the last page and repeats rows.
7. Timeout or network error: the Actor retries bounded times with exponential backoff and a new session, then keeps any already-saved pages.
8. Endpoint `404`: the API version changed. Re-run discovery against the live annuaire network traffic and update `API_PATH` and this document before retrying.

## Actor resilience behavior

- One shared impit client is reused across pages until a request fails.
- On a retryable failure, the client is replaced with the next working browser profile and a fresh proxy session.
- `403`, `407`, `429`, `594`, `5xx`, timeouts, and DataDome challenge bodies are retryable. Other `4xx` responses are terminal.
- `Retry-After` is honored and capped at 30 seconds; otherwise bounded exponential backoff with jitter is used.
- Page failures are isolated. A failed later page keeps earlier dataset batches; a failed first page fails the run with a diagnostic message.
- Response parsing is tolerant of key casing and documented alternative array keys. Dataset field names remain unchanged.

## Access and legal note

SeLoger's terms prohibit automated extraction, and its robots file disallows `/slr_idb/api/*`. This document records a technical flow for maintainers and for runs the operator is permitted to perform. SeLoger may deny any session at any time. Supported, durable production access remains the AVIV/SeLoger partner route:

- https://www.developers.aviv-group.com/guides/how-to-onboard-on-aviv-apis/onboarding-path-french-apis-seloger-services
- https://www.seloger.com/Conditions_Generales_d_Utilisation.html
