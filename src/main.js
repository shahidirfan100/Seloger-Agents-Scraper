import { Actor, log } from 'apify';
import { Impit } from 'impit';

import {
    buildApiUrl,
    classifyResponse,
    DEFAULT_COUNT_PER_PAGE,
    DEFAULT_PROXY_CONFIGURATION,
    extractIntermediaries,
    getField,
    mapIntermediary,
    MAX_PAGES,
    MAX_REDIRECTS,
    normalizeRedirectPath,
    parseIntermediaryTypes,
    parseRetryAfter,
    parseStartUrl,
    REQUEST_HEADERS,
    retryDelay,
    toPositiveInteger,
} from './lib.js';

const PROFILES = ['chrome151', 'chrome142', 'chrome'];
const REQUEST_TIMEOUT_MS = 45_000;
const MAX_CONCURRENT_PAGES = 5;
const PROJECT_TYPE = '1';

const DATADOME_HINT =
    'SeLoger answered with a DataDome captcha. Enable Apify Unblocker units, or set proxyConfiguration to a working proxy group or provider. See API_DISCOVERY.md.';

let sessionCounter = 0;

function sleep(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function describeError(error) {
    return error instanceof Error ? error.message : String(error);
}

async function requestPage({ apiUrl, proxyConfiguration, startIndex }) {
    let lastReason = 'unknown error';

    for (let attempt = 0; attempt < PROFILES.length; attempt += 1) {
        const profile = PROFILES[(startIndex + attempt) % PROFILES.length];
        let proxyUrl;

        if (proxyConfiguration) {
            try {
                sessionCounter += 1;
                proxyUrl = await proxyConfiguration.newUrl(
                    `slg_${Date.now().toString(36)}_${sessionCounter.toString(36)}`,
                );
            } catch (error) {
                return {
                    ok: false,
                    reason: `proxy error: ${describeError(error)}`,
                    nextProfileIndex: startIndex + attempt + 1,
                };
            }
        }

        try {
            const client = new Impit({
                browser: profile,
                timeout: REQUEST_TIMEOUT_MS,
                ...(proxyUrl && { proxyUrl, ignoreTlsErrors: true }),
            });
            const response = await client.fetch(apiUrl, { headers: REQUEST_HEADERS });
            const text = await response.text();
            const verdict = classifyResponse({
                status: response.status,
                text,
                datadome: response.headers.get('x-datadome'),
            });

            if (verdict.kind === 'ok' || verdict.kind === 'redirect') {
                return { ok: true, data: verdict.data, profile, nextProfileIndex: startIndex + attempt + 1 };
            }

            lastReason = verdict.reason;
            if (verdict.kind === 'fatal') {
                return {
                    ok: false,
                    fatal: true,
                    status: response.status,
                    reason: verdict.reason,
                    nextProfileIndex: startIndex + attempt + 1,
                };
            }

            if (attempt < PROFILES.length - 1) {
                await sleep(retryDelay(attempt + 1, parseRetryAfter(response.headers.get('retry-after'))));
            }
        } catch (error) {
            lastReason = describeError(error);
            if (attempt < PROFILES.length - 1) await sleep(retryDelay(attempt + 1));
        }
    }

    return { ok: false, reason: lastReason, nextProfileIndex: startIndex + PROFILES.length };
}

await Actor.init();

try {
    const input = (await Actor.getInput()) ?? {};
    const startUrl = input.startUrl ?? input.start_url;
    const parsed = parseStartUrl(startUrl);
    const intermediaryTypes = input.intermediary_types
        ? parseIntermediaryTypes(input.intermediary_types)
        : parsed.intermediaryTypes;
    const resultsWanted = toPositiveInteger(input.results_wanted, 20);
    const countPerPage = DEFAULT_COUNT_PER_PAGE;

    const proxyOptions = input.proxyConfiguration ?? (Actor.isAtHome() ? DEFAULT_PROXY_CONFIGURATION : undefined);
    const proxyConfiguration = proxyOptions ? await Actor.createProxyConfiguration(proxyOptions) : undefined;
    if (!proxyConfiguration) {
        log.warning('No proxy configured. SeLoger will likely answer with a DataDome captcha.');
    }

    log.info(
        `Start | target=${resultsWanted} | page_size=${countPerPage} | concurrency=${MAX_CONCURRENT_PAGES} | types=${intermediaryTypes.join(',')} | urlPath=${parsed.urlPath}`,
    );

    let { urlPath } = parsed;
    let totalSaved = 0;
    let pagesProcessed = 0;
    let totalResults;
    let placeId;
    let placeType;
    const seenIds = new Set();
    const usedProfiles = new Set();

    const fetchPage = async (targetPage) => {
        const apiUrl = buildApiUrl({ urlPath, pageNumber: targetPage, countPerPage, intermediaryTypes });
        const startedAt = Date.now();
        const result = await requestPage({ apiUrl, proxyConfiguration, startIndex: targetPage });
        if (result.ok) usedProfiles.add(result.profile);
        log.info(
            `Fetched page ${targetPage} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s${result.ok ? ` (${result.profile})` : ''}`,
        );
        return { page: targetPage, ...result };
    };

    const savePage = async (targetPage, data) => {
        const rows = extractIntermediaries(data);
        const redirectUrl = getField(data, 'redirectUrl');
        totalResults = toPositiveInteger(getField(data, 'intermediariesCount'), totalResults);

        if (rows.length === 0) {
            log.info(`Page ${targetPage}: 0 rows.`);
            return { rowCount: 0 };
        }

        const locality = getField(data, 'locality') || {};
        const place = getField(locality, 'place') || {};
        placeId = getField(place, 'id') ?? placeId;
        placeType = getField(place, 'type') ?? placeType;
        const breadcrumbRaw = getField(data, 'breadCrumb');
        const seoBlocksRaw = getField(data, 'seoBlocks');
        const breadcrumb = Array.isArray(breadcrumbRaw) ? breadcrumbRaw : [];
        const seoBlocks = Array.isArray(seoBlocksRaw) ? seoBlocksRaw : [];

        const records = [];
        for (const [index, intermediary] of rows.entries()) {
            if (totalSaved + records.length >= resultsWanted) break;

            const intermediaryId = getField(intermediary, 'intermediaryId');
            if (!intermediaryId || seenIds.has(intermediaryId)) continue;

            const record = mapIntermediary(intermediary, {
                pageNumber: targetPage,
                pageResultCount: rows.length,
                countPerPage,
                rankOnPage: index + 1,
                rankGlobal: (targetPage - 1) * countPerPage + index + 1,
                totalResults,
                localityUrlPath: getField(locality, 'urlPath'),
                localityPlaceId: placeId,
                localityPlaceType: placeType,
                localityName: getField(place, 'name'),
                localityPostalCode: getField(place, 'postalCode'),
                breadcrumbCount: breadcrumb.length,
                firstBreadcrumbLabel: getField(breadcrumb[0], 'label'),
                seoBlocksCount: seoBlocks.length,
                redirectUrl,
                geoApiPlaceId: placeId !== undefined ? String(placeId) : undefined,
                geoApiPlaceType: placeType !== undefined ? String(placeType) : undefined,
                projectType: PROJECT_TYPE,
                intermediaryTypes,
                searchUrl: parsed.normalizedUrl,
            });

            if (!record) continue;
            seenIds.add(intermediaryId);
            records.push(record);
        }

        if (records.length > 0) {
            await Actor.pushData(records);
            totalSaved += records.length;
            log.info(
                `Page ${targetPage}: ${rows.length} rows, saved ${records.length} (${totalSaved}/${resultsWanted}).`,
            );
        } else {
            log.info(`Page ${targetPage}: ${rows.length} rows, no new intermediaries.`);
        }

        return { rowCount: rows.length };
    };

    let first;
    let redirects = 0;
    for (;;) {
        first = await fetchPage(1);
        if (!first.ok) {
            const hint = first.reason.includes('DataDome') ? ` ${DATADOME_HINT}` : ' See API_DISCOVERY.md.';
            throw new Error(`SeLoger request failed: ${first.reason}.${hint}`);
        }

        const rows = extractIntermediaries(first.data);
        const redirectUrl = getField(first.data, 'redirectUrl');
        if (rows.length === 0 && redirectUrl && redirects < MAX_REDIRECTS) {
            const redirectedPath = normalizeRedirectPath(redirectUrl);
            if (redirectedPath && redirectedPath !== urlPath) {
                redirects += 1;
                urlPath = redirectedPath;
                log.info(`Following directory redirect to ${urlPath}.`);
                continue;
            }
        }
        break;
    }

    pagesProcessed += 1;
    const firstPage = await savePage(1, first.data);
    let stop = firstPage.rowCount < countPerPage || totalSaved >= resultsWanted;
    let nextPage = 2;

    while (!stop && nextPage <= MAX_PAGES) {
        const neededPages = Math.ceil((resultsWanted - totalSaved) / countPerPage);
        const batchSize = Math.min(MAX_CONCURRENT_PAGES, neededPages, MAX_PAGES - nextPage + 1);
        if (batchSize <= 0) break;
        const batchEnd = nextPage + batchSize;
        const pages = [];
        for (let page = nextPage; page < batchEnd; page += 1) pages.push(page);
        const results = (await Promise.all(pages.map(fetchPage))).sort((a, b) => a.page - b.page);

        for (const result of results) {
            if (!result.ok) {
                log.warning(`Page ${result.page} failed (${result.reason}). Keeping ${totalSaved} saved records.`);
                stop = true;
                break;
            }

            pagesProcessed += 1;
            const processed = await savePage(result.page, result.data);
            if (processed.rowCount < countPerPage) {
                stop = true;
                break;
            }
            if (totalSaved >= resultsWanted) {
                stop = true;
                break;
            }
        }

        nextPage += batchSize;
    }

    log.info(
        `Done | saved=${totalSaved} | pages=${pagesProcessed} | total_results=${totalResults ?? 'unknown'} | profiles=${[...usedProfiles].join(',') || 'none'}`,
    );
    await Actor.exit();
} catch (error) {
    const message = describeError(error);
    log.error(`Run failed: ${message}`);
    await Actor.fail(message);
}
