# SeLoger Agent Directory API Discovery

Research date: 2026-12-03. This file replaces the earlier discovery notes. Read it first whenever the Actor fails or returns no rows.

## Target

Public SeLoger annuaire pages, for example `https://www.seloger.com/annuaire/paris-75000/`. The page lists real estate agencies, independent consultants, developers, and property administrators.

## Selected API (primary)

- Endpoint: `GET https://www.seloger.com/slr_idb/api/v4/intermediaries`
- Transport: direct HTTP with `impit` browser emulation. No JavaScript execution and no separate cookie bootstrap.
- Proxy: Apify Unblocker group (`UNBLOCKER`). SeLoger protects this host with DataDome; direct and residential requests currently receive a captcha (see the access status below).
- Verified good data: run `QcWylL0xkbd2Yqf1x` on 2026-12-03 returned 20 mapped items in 26s with `chrome151`. Run `dS4K7GvaQvJuQzKmb` returned 250 items across 3 pages in 54s with contiguous ranks 1-250.
- 2026-11-20: run `w7lOJTjCHDfslNh2e` returned 20 mapped items. Run `qZFybhjKQrN4tNByo` failed 7 minutes earlier with a DataDome challenge, so denials were intermittent before the proxy fix.

## Request contract

| Item                | Value                                                   |
| ------------------- | ------------------------------------------------------- |
| Method              | `GET`                                                   |
| URL                 | `https://www.seloger.com/slr_idb/api/v4/intermediaries` |
| `urlPath`           | Annuaire path such as `/annuaire/paris-75000/`          |
| `intermediaryTypes` | Repeated key, values `1`, `2`, `3`, `5`                 |
| `countPerPage`      | Fixed at `100` for the whole run                        |
| `page`              | 1-based page number                                     |
| `accept`            | `application/json`                                      |
| `accept-language`   | `fr-FR,fr;q=0.9`                                        |
| `x-business-unit`   | `1`                                                     |

No cookies, authorization header, or AppToken are sent. `impit` generates the user agent, `sec-ch-ua*`, `sec-fetch-*`, `accept-encoding`, and the matching TLS profile. Browser profiles used in rotation: `chrome151`, `chrome142`, `chrome`.

The Unblocker proxy terminates TLS with its own certificate, so requests through a proxy set `ignoreTlsErrors: true` in `impit`. Direct requests keep certificate verification enabled.

`geoApiPlaceId` and `geoApiPlaceType` are not required. The API resolves the place from `urlPath` and returns it in `locality.place`.

## Response shape

Top-level keys: `robotsTag`, `breadCrumb`, `seoBlocks`, `seoContent`, `intermediaries`, `intermediariesCount`, `locality`, `redirectUrl`.

Each row in `intermediaries[]`: `intermediaryId`, `id`, `idRcu`, `origin`, `logo`, `intermediaryType`, `name`, `rating`, `properties`, `url`, `description`.

- `properties`: `sellCount`, `rentCount`, `soldCount`, `proSelectionCount`
- `rating`: `value`, `reviewsCount`
- `locality.place`: `id`, `type`, `name`, `postalCode`

Redacted mapped sample from run `w7lOJTjCHDfslNh2e` (2026-11-20, 20 items):

```json
{
    "intermediary_id": 680759,
    "seloger_id": "538765",
    "id_rcu": "RC-1900821",
    "origin": "SELOGER",
    "intermediary_type": 1,
    "intermediary_type_label": "Real estate agency",
    "name": "Chazalie",
    "intermediary_url_path": "/professionnels-immobilier/B8KNUnocA5KBp6NW8GfRh8",
    "profile_url": "https://www.seloger.com/professionnels-immobilier/B8KNUnocA5KBp6NW8GfRh8",
    "logo_alt": "Logo du pro Chazalie",
    "rating_value": 0,
    "rating_reviews_count": 0,
    "sell_count": 0,
    "rent_count": 0,
    "sold_count": 0,
    "pro_selection_count": 0,
    "rank_on_page": 1,
    "rank_global": 1,
    "page_result_count": 100,
    "page": 1,
    "count_per_page": 100,
    "total_results": 3290,
    "locality_url_path": "/annuaire/agences-immobilieres/paris-75000/",
    "locality_place_id": 138724240,
    "locality_place_type": "city",
    "locality_name": "Paris",
    "locality_postal_code": "75000",
    "breadcrumb_count": 4,
    "first_breadcrumb_label": "Immobilier",
    "seo_blocks_count": 4,
    "geo_api_place_id": "138724240",
    "geo_api_place_type": "city",
    "project_type": "1",
    "intermediary_types": [1, 2, 3, 5],
    "search_url": "https://www.seloger.com/annuaire/paris-75000/#intermediaryTypes=1&intermediaryTypes=2&intermediaryTypes=3&intermediaryTypes=5",
    "scraped_at": "2026-11-20T05:59:50.903Z"
}
```

## Pagination

- Offset is `(page - 1) * countPerPage`. The page size stays constant at 100 so offsets do not shift between pages.
- Page 1 is fetched first to resolve redirects and the total. Later pages are fetched in parallel, up to 5 at a time, capped by the pages still needed for `results_wanted`.
- Stop when a page returns fewer than 100 rows, when `results_wanted` is reached, or when a page returns zero rows.
- Some paths return `200` with zero rows and a `redirectUrl`. Example: `/annuaire/paris-75000/` resolves to `/annuaire/agences-immobilieres/paris-75000/`. The Actor follows up to two redirects before treating the result as empty.
- Rows are deduplicated by `intermediaryId` across pages.

## Profile matrix through Unblocker (2026-12-03)

One request per profile, `countPerPage=20`, fresh Unblocker session each. Every profile returned 200 with 20 rows.

| Profile      | Latency              |
| ------------ | -------------------- |
| `ios18`      | 8.0s                 |
| `chrome142`  | 8.4s (repeat 29.4s)  |
| `okhttp`     | 24.1s                |
| `chrome`     | 24.2s                |
| `chrome151`  | 25.4s (repeat 27.1s) |
| `chrome136`  | 26.6s (repeat 32.3s) |
| `firefox144` | 28.1s                |
| `chrome131`  | 33.4s                |

All profiles pass through Unblocker. Latency is dominated by the challenge solve and the exit, not the fingerprint; the same profile ranged from 8s to 33s across sessions. Profile rotation remains only as failure recovery, not as a speed or access lever.

## Concurrency

- Reusing one client and one Unblocker session across 3 pages did not reuse the challenge: 19.6s, 18.2s, 16.7s.
- 3 pages fetched in parallel: 30.2s wall, versus roughly 55s sequential.
- 5 pages fetched in parallel: 33.2s wall.
- Actor runs: 400 items in 98s (page 1 took 62s, pages 2-4 in parallel took 35s); 600 items in 160s. Individual pages ranged from 11s to 62s.
- The Actor fetches page 1 sequentially to resolve redirects and totals, then fetches up to 5 later pages concurrently. The batch is capped by the pages still needed for `results_wanted`, so small runs stay at one request.

## Field mapping to dataset

| Dataset field                                                   | Source                                                               |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| `intermediary_id`                                               | `intermediaries[].intermediaryId`                                    |
| `seloger_id`                                                    | `intermediaries[].id`                                                |
| `id_rcu`                                                        | `intermediaries[].idRcu`                                             |
| `origin`                                                        | `intermediaries[].origin`                                            |
| `intermediary_type`                                             | `intermediaries[].intermediaryType`                                  |
| `intermediary_type_label`                                       | local map of `intermediaryType`                                      |
| `name`                                                          | `intermediaries[].name`                                              |
| `description`                                                   | `intermediaries[].description`                                       |
| `intermediary_url_path`                                         | `intermediaries[].url`                                               |
| `profile_url`                                                   | `intermediaries[].url` made absolute                                 |
| `logo_src`, `logo_alt`                                          | `intermediaries[].logo.src`, `.alt`                                  |
| `rating_value`, `rating_reviews_count`                          | `intermediaries[].rating.value`, `.reviewsCount`                     |
| `sell_count`, `rent_count`, `sold_count`, `pro_selection_count` | `intermediaries[].properties.*`                                      |
| `rank_on_page`, `rank_global`                                   | computed from page and index                                         |
| `page`, `page_result_count`, `count_per_page`                   | request and response counts                                          |
| `total_results`                                                 | `intermediariesCount`                                                |
| `locality_*`, `geo_api_place_*`                                 | `locality.place` and `locality.urlPath`                              |
| `breadcrumb_count`, `first_breadcrumb_label`                    | `breadCrumb`                                                         |
| `seo_blocks_count`                                              | `seoBlocks.length`                                                   |
| `redirect_url`                                                  | `redirectUrl`                                                        |
| `project_type`                                                  | constant `"1"` (sent for contract compatibility; ignored by the API) |
| `intermediary_types`                                            | requested type list                                                  |
| `search_url`                                                    | normalized input URL                                                 |
| `scraped_at`                                                    | run timestamp                                                        |

## Access status (tested 2026-12-03)

Every request below used the same endpoint, with and without a France country pin. All failed with a DataDome captcha.

| Attempt                                                                                                                                  | Result                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `impit`, profiles `chrome151`, `chrome142`, `chrome136`, `chrome131`, `chrome`, `ios18`, `okhttp`, `okhttp4`, `firefox144`, `firefox135` | 403, captcha body                                                                                          |
| 24 requests, 4 profiles x 6 countries, fresh residential session each                                                                    | 0/24 succeeded                                                                                             |
| HTML warm-up on `/annuaire/paris-75000/`, 9s wait, then API                                                                              | 403 on both                                                                                                |
| Referer, origin, and `sec-fetch-*` headers added                                                                                         | 403                                                                                                        |
| Playwright Chromium, headful and headless, residential                                                                                   | DataDome captcha page, then 403 on API                                                                     |
| Camoufox (stealth Firefox), headful and headless                                                                                         | DataDome captcha page, then 403 on API                                                                     |
| Googlebot and bingbot user agents                                                                                                        | 403                                                                                                        |
| Proxy groups `RESIDENTIAL`, `BUYPROXIES94952`, `StaticUS3`                                                                               | 403                                                                                                        |
| `api-seloger.svc.groupe-seloger.com` mobile endpoints                                                                                    | 403 captcha                                                                                                |
| Apify `UNBLOCKER` proxy group                                                                                                            | connection rejected while unblocker units were disabled; after units were enabled, the proxy tunnel opened |

`pro.seloger.com` returns 200, but it is the professional marketing site and contains no public agency directory.

Conclusion: no browser fingerprint, header set, or residential/static proxy group tested on 2026-12-03 passed DataDome. The Unblocker proxy does pass: after units were enabled, both the 20-item and 250-item runs succeeded. The Actor defaults to `UNBLOCKER` and fails with a diagnostic when the proxy cannot be created or the captcha persists.

## Rejected candidates

| Candidate                                       | Evidence                                                                      | Decision                                       |
| ----------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------- |
| `api-seloger.svc.groupe-seloger.com` mobile API | 403 captcha on `/api/v1/security/authenticate` and `/api/v1/locations/search` | Rejected                                       |
| Playwright and Camoufox browsers                | DataDome captcha page from every tested exit                                  | Rejected; adds size and does not pass the gate |
| Residential and static proxy groups             | 0/24 fresh sessions; all groups 403                                           | Rejected for this target                       |
| `logic-immo.com` annuaire                       | 403 DataDome                                                                  | Rejected                                       |
| `pro.seloger.com`                               | 200 but no agency directory                                                   | Not a data source                              |

## Failure log (append-only)

| Date             | Symptom                                               | Cause                                            | Fix or status                                              |
| ---------------- | ----------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------- |
| 2026-11-20 05:51 | Page 1 failed: DataDome challenge, 0 items            | Proxy exit rejected                              | Retried with a new profile and session; next run succeeded |
| 2026-11-20 05:59 | 20 items saved with `chrome142`                       | Normal success                                   | Recorded as the last verified good output                  |
| 2026-12-03       | All 10 `impit` profiles 403                           | DataDome hardened by IP, not fingerprint         | Profile rotation alone is no longer sufficient             |
| 2026-12-03       | 0/24 fresh residential sessions                       | Exit reputation rejected                         | Requires Unblocker or another passing exit                 |
| 2026-12-03       | Playwright and Camoufox captcha pages                 | Interactive challenge served to browser sessions | Browser path removed from the Actor                        |
| 2026-12-03       | `UNBLOCKER` proxy connection rejected                 | Unblocker units limit exceeded on the account    | Actor rebuilt around `UNBLOCKER`; units enabled            |
| 2026-12-03 11:41 | `InvalidCertificate(UnknownIssuer)` through Unblocker | The proxy re-signs TLS with its own CA           | Set `ignoreTlsErrors: true` for proxied requests only      |
| 2026-12-03 11:42 | 20 items, 1 page, `total_results=3281`                | Normal success on `chrome151`                    | Run `QcWylL0xkbd2Yqf1x`                                    |
| 2026-12-03 11:43 | 250 items, 3 pages, ranks 1-250, no duplicates        | Pagination and profile rotation verified         | Run `dS4K7GvaQvJuQzKmb`                                    |
| 2026-12-03 12:05 | 600 items, 6 pages, 160s                              | A 5-page batch hit a slow retry (~130s)          | Concurrency kept at 5; variance comes from the challenge   |
| 2026-12-03 12:11 | 400 items, 4 pages, 98s; batch of 3 took 35s          | Parallel pages reduce wall time                  | Run `1zZHGoesxLuPcIhAa`                                    |
| 2026-12-03 12:56 | All 8 profiles 200 through Unblocker                  | Fingerprint is not the constraint                | Rotation kept only as failure recovery                     |

## Failure diagnosis playbook

1. Read this file first.
2. Check the run log for the last HTTP status and whether a proxy URL was created.
3. `proxy error` or connection rejected: the proxy group is unavailable. Check Unblocker units on the account.
4. `DataDome captcha challenge`: the exit did not pass. Confirm the `UNBLOCKER` group is enabled and retry. Rotating browser profiles does not solve an IP-reputation block.
5. `InvalidCertificate(UnknownIssuer)`: the request went through a proxy that re-signs TLS. Proxied requests must set `ignoreTlsErrors: true`.
6. `200` with no intermediaries array: compare response keys with the shape above. The Actor reports the observed keys.
7. `200` with `redirectUrl` and zero rows: the path is not canonical. The Actor follows it automatically.
8. `404`: the API version changed. Re-run discovery against live annuaire traffic and update `API_PATH` and this file.
9. Repeated rows: keep `countPerPage` constant at 100.

## Access and legal note

SeLoger's terms prohibit automated extraction, and its robots file disallows parts of the site. This document records a technical flow for maintainers and for runs the operator is permitted to perform. SeLoger may deny any session at any time. Supported, durable production access is the AVIV/SeLoger partner route:

- https://www.developers.aviv-group.com/guides/how-to-onboard-on-aviv-apis/onboarding-path-french-apis-seloger-services
- https://www.seloger.com/Conditions_Generales_d_Utilisation.html
