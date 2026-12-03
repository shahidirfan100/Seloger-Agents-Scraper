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
const PROJECT_TYPE = '1';

const DATADOME_HINT =
    'SeLoger answered with a DataDome captcha. Enable Apify Unblocker units, or set proxyConfiguration to a working proxy group or provider. See API_DISCOVERY.md.';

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
                proxyUrl = await proxyConfiguration.newUrl(`slg_${Date.now().toString(36)}_${attempt}`);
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
        `Start | target=${resultsWanted} | page_size=${countPerPage} | types=${intermediaryTypes.join(',')} | urlPath=${parsed.urlPath}`,
    );

    let { urlPath } = parsed;
    let pageNumber = 1;
    let redirects = 0;
    let totalSaved = 0;
    let pagesProcessed = 0;
    let totalResults;
    let placeId;
    let placeType;
    let profileCursor = 0;
    const seenIds = new Set();
    const usedProfiles = new Set();

    while (totalSaved < resultsWanted && pageNumber <= MAX_PAGES) {
        const apiUrl = buildApiUrl({ urlPath, pageNumber, countPerPage, intermediaryTypes });
        const result = await requestPage({ apiUrl, proxyConfiguration, startIndex: profileCursor });
        profileCursor = result.nextProfileIndex;

        if (!result.ok) {
            if (totalSaved === 0) {
                const hint = result.reason.includes('DataDome') ? ` ${DATADOME_HINT}` : ' See API_DISCOVERY.md.';
                throw new Error(`SeLoger request failed: ${result.reason}.${hint}`);
            }
            log.warning(`Page ${pageNumber} failed (${result.reason}). Keeping ${totalSaved} saved records.`);
            break;
        }

        usedProfiles.add(result.profile);
        pagesProcessed += 1;
        const { data } = result;
        const rows = extractIntermediaries(data);
        const redirectUrl = getField(data, 'redirectUrl');
        totalResults = toPositiveInteger(getField(data, 'intermediariesCount'), totalResults);

        if (rows.length === 0 && redirectUrl && redirects < MAX_REDIRECTS) {
            const redirectedPath = normalizeRedirectPath(redirectUrl);
            if (redirectedPath && redirectedPath !== urlPath) {
                redirects += 1;
                urlPath = redirectedPath;
                log.info(`Following directory redirect to ${urlPath}.`);
                continue;
            }
        }

        if (rows.length === 0) {
            log.info(`No intermediaries returned for page ${pageNumber}.`);
            break;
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
                pageNumber,
                pageResultCount: rows.length,
                countPerPage,
                rankOnPage: index + 1,
                rankGlobal: (pageNumber - 1) * countPerPage + index + 1,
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
                `Page ${pageNumber}: ${rows.length} rows, saved ${records.length} (${totalSaved}/${resultsWanted}).`,
            );
        } else {
            log.info(`Page ${pageNumber}: ${rows.length} rows, no new intermediaries.`);
        }

        if (rows.length < countPerPage) break;
        pageNumber += 1;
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
