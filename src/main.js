import { Actor, log } from 'apify';
import { Impit } from 'impit';

const API_ORIGIN = 'https://www.seloger.com';
const API_PATH = '/slr_idb/api/v4/intermediaries';
const DEFAULT_INTERMEDIARY_TYPES = [1, 2, 3, 5];
const DEFAULT_PROJECT_TYPE = '1';
const DEFAULT_COUNT_PER_PAGE = 100;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRY_DELAY_MS = 30_000;
const MAX_PAGES = 500;
const MAX_REDIRECTS = 3;
const PROFILE_SEQUENCE = ['chrome151', 'chrome142', 'ios18', 'okhttp', 'okhttp4', 'chrome131'];
const DEFAULT_PROXY_CONFIGURATION = {
    useApifyProxy: true,
    apifyProxyGroups: ['RESIDENTIAL'],
};
const REQUEST_HEADERS = {
    accept: 'application/json',
    'accept-language': 'fr-FR,fr;q=0.9',
    'x-business-unit': '1',
};

const INTERMEDIARY_TYPE_LABELS = {
    1: 'Real estate agency',
    2: 'Independent consultant',
    3: 'Developer',
    5: 'Property administrator',
};

const sleep = (ms) =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getField(record, ...names) {
    if (!isRecord(record)) return undefined;

    for (const name of names) {
        if (Object.hasOwn(record, name)) return record[name];
    }

    const normalizedNames = new Set(names.map((name) => String(name).toLowerCase()));
    const matchingKey = Object.keys(record).find((key) => normalizedNames.has(key.toLowerCase()));
    return matchingKey === undefined ? undefined : record[matchingKey];
}

function toPositiveInteger(value, fallback) {
    const normalizedValue = typeof value === 'string' ? value.trim() : value;
    const parsed = Number(normalizedValue);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function getQueryValues(params, name) {
    const normalizedName = name.toLowerCase();
    return [...params.entries()].filter(([key]) => key.toLowerCase() === normalizedName).map(([, value]) => value);
}

function normalizeIntermediaryTypes(value, fallback) {
    let source = fallback;
    if (Array.isArray(value)) {
        source = value;
    } else if (value !== undefined && value !== null && value !== '') {
        source = [value];
    }

    const parsed = source
        .flatMap((item) => String(item).split(','))
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => Number(item))
        .filter((item) => Number.isSafeInteger(item) && item > 0);

    if (parsed.length === 0) return [...fallback];
    return Array.from(new Set(parsed));
}

function parseIntermediaryTypesInput(value) {
    if (value === undefined || value === null || value === '') return undefined;
    const parsed = normalizeIntermediaryTypes(value, []);
    return parsed.length > 0 ? parsed : undefined;
}

function normalizeProjectType(value, fallback) {
    const normalizedValue = String(value ?? '').trim();
    return ['1', '2'].includes(normalizedValue) ? normalizedValue : fallback;
}

function toAbsoluteSelogerUrl(url) {
    if (!url || typeof url !== 'string') return undefined;
    try {
        return new URL(url, API_ORIGIN).href;
    } catch {
        return undefined;
    }
}

function normalizeUrlPath(urlPath, fallback) {
    if (!urlPath || typeof urlPath !== 'string') return fallback;
    const trimmed = urlPath.trim();
    if (!trimmed) return fallback;

    let path = trimmed;
    if (/^https?:\/\//i.test(path)) {
        try {
            path = new URL(path).pathname;
        } catch {
            return fallback;
        }
    }

    if (!path.startsWith('/')) path = `/${path}`;
    return path.endsWith('/') ? path : `${path}/`;
}

function parseStartUrl(url) {
    const normalizedUrl = toAbsoluteSelogerUrl(String(url || '').trim());
    if (!normalizedUrl) throw new Error('startUrl must be a valid SeLoger annuaire URL.');

    const parsed = new URL(normalizedUrl);
    const hostname = parsed.hostname.toLowerCase();
    if (hostname !== 'seloger.com' && !hostname.endsWith('.seloger.com')) {
        throw new Error('startUrl must point to a SeLoger annuaire page.');
    }

    const hashParams = new URLSearchParams(parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash);
    const getUrlValues = (name) => [
        ...getQueryValues(parsed.searchParams, name),
        ...getQueryValues(hashParams, name),
    ];

    return {
        normalizedUrl: parsed.href,
        urlPath: normalizeUrlPath(parsed.pathname, '/annuaire/'),
        geoApiPlaceId: getUrlValues('geoApiPlaceId')[0],
        geoApiPlaceType: getUrlValues('geoApiPlaceType')[0],
        projectType: getUrlValues('projectType')[0] || DEFAULT_PROJECT_TYPE,
        intermediaryTypes: normalizeIntermediaryTypes(getUrlValues('intermediaryTypes'), DEFAULT_INTERMEDIARY_TYPES),
    };
}

function normalizeLocation(location) {
    if (typeof location === 'string') {
        const value = location.trim();
        if (!value) return {};

        if (/^https?:\/\//i.test(value)) {
            try {
                const url = new URL(toAbsoluteSelogerUrl(value));
                return { localityUrlPath: normalizeUrlPath(url.pathname, undefined) };
            } catch {
                return {};
            }
        }

        const slug = value.replace(/^\/?(?:annuaire\/)?/, '').replace(/\/$/, '');
        return { localityUrlPath: normalizeUrlPath(`/annuaire/${slug}/`, undefined) };
    }

    if (!isRecord(location)) return {};

    return {
        geoApiPlaceId: getField(location, 'geoApiPlaceId', 'geo_api_place_id', 'placeId', 'id'),
        geoApiPlaceType: getField(location, 'geoApiPlaceType', 'geo_api_place_type', 'placeType', 'type'),
        localityUrlPath: normalizeUrlPath(
            getField(location, 'urlPath', 'url_path', 'localityUrlPath'),
            undefined,
        ),
    };
}

function normalizeFilters(filters, parsedUrl) {
    const source = isRecord(filters) ? filters : {};
    return {
        projectType: normalizeProjectType(
            getField(source, 'projectType', 'project_type'),
            parsedUrl.projectType,
        ),
        intermediaryTypes: normalizeIntermediaryTypes(
            getField(source, 'intermediaryTypes', 'intermediary_types'),
            parsedUrl.intermediaryTypes,
        ),
    };
}

function buildApiUrl(params) {
    const query = new URLSearchParams();
    query.set('urlPath', params.urlPath);
    if (params.geoApiPlaceId) query.set('geoApiPlaceId', String(params.geoApiPlaceId));
    if (params.geoApiPlaceType) query.set('geoApiPlaceType', String(params.geoApiPlaceType));
    query.set('countPerPage', String(params.countPerPage));
    query.set('page', String(params.pageNumber));
    for (const type of params.intermediaryTypes) {
        query.append('intermediaryTypes', String(type));
    }
    return `${API_ORIGIN}${API_PATH}?${query.toString()}`;
}

function cleanData(value) {
    if (value === null || value === undefined || value === '') return undefined;

    if (Array.isArray(value)) {
        const cleaned = value.map((entry) => cleanData(entry)).filter((entry) => entry !== undefined);
        return cleaned.length > 0 ? cleaned : undefined;
    }

    if (typeof value === 'object') {
        const entries = Object.entries(value)
            .map(([key, entry]) => [key, cleanData(entry)])
            .filter(([, entry]) => entry !== undefined);
        return entries.length > 0 ? Object.fromEntries(entries) : undefined;
    }

    return value;
}

function mapIntermediary(intermediary, context) {
    const intermediaryType = getField(intermediary, 'intermediaryType');
    const properties = getField(intermediary, 'properties') || {};
    const logo = getField(intermediary, 'logo') || {};
    const rating = getField(intermediary, 'rating') || {};

    return {
        intermediary_id: getField(intermediary, 'intermediaryId'),
        seloger_id: getField(intermediary, 'id'),
        id_rcu: getField(intermediary, 'idRcu'),
        origin: getField(intermediary, 'origin'),
        intermediary_type: intermediaryType,
        intermediary_type_label: INTERMEDIARY_TYPE_LABELS[intermediaryType],
        name: getField(intermediary, 'name'),
        description: getField(intermediary, 'description'),
        intermediary_url_path: getField(intermediary, 'url'),
        profile_url: toAbsoluteSelogerUrl(getField(intermediary, 'url')),
        logo_src: getField(logo, 'src'),
        logo_alt: getField(logo, 'alt'),
        rating_value: getField(rating, 'value'),
        rating_reviews_count: getField(rating, 'reviewsCount'),
        sell_count: getField(properties, 'sellCount'),
        rent_count: getField(properties, 'rentCount'),
        sold_count: getField(properties, 'soldCount'),
        pro_selection_count: getField(properties, 'proSelectionCount'),
        rank_on_page: context.rankOnPage,
        rank_global: context.rankGlobal,
        page_result_count: context.pageResultCount,
        page: context.pageNumber,
        count_per_page: context.countPerPage,
        total_results: context.totalResults,
        locality_url_path: context.localityUrlPath,
        locality_place_id: context.localityPlaceId,
        locality_place_type: context.localityPlaceType,
        locality_name: context.localityName,
        locality_postal_code: context.localityPostalCode,
        breadcrumb_count: context.breadcrumbCount,
        first_breadcrumb_label: context.firstBreadcrumbLabel,
        seo_blocks_count: context.seoBlocksCount,
        redirect_url: context.redirectUrl,
        geo_api_place_id: context.geoApiPlaceId,
        geo_api_place_type: context.geoApiPlaceType,
        project_type: context.projectType,
        intermediary_types: context.intermediaryTypes,
        search_url: context.searchUrl,
        scraped_at: new Date().toISOString(),
    };
}

function getErrorMessage(error) {
    return String(error?.message || error || 'unknown error')
        .split(/\r?\n/, 1)[0]
        .slice(0, 400)
        .replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, '$1[redacted]@')
        .replace(/\b((?:proxy-)?authorization|cookie|(?:x-)?api[-_]?key|token)\s*[:=]\s*[^,\s;]+/gi, '$1=[redacted]');
}

function isChallengeText(value) {
    return /captcha-delivery\.com|datadome|please enable js and disable any ad blocker|x-datadome/i.test(
        String(value || ''),
    );
}

function extractIntermediaries(payload) {
    const candidates = ['intermediaries', 'intermediariesList', 'results', 'items', 'data'];
    for (const key of candidates) {
        const value = getField(payload, key);
        if (Array.isArray(value)) return { rows: value, key };
    }
    return { rows: null, key: null };
}

function parseRetryAfter(value) {
    const raw = String(value || '').trim();
    if (!raw) return undefined;

    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);

    const timestamp = Date.parse(raw);
    if (Number.isFinite(timestamp)) return Math.min(Math.max(0, timestamp - Date.now()), MAX_RETRY_DELAY_MS);

    return undefined;
}

function retryDelay(attempt, retryAfterMs) {
    if (retryAfterMs !== undefined) return retryAfterMs;
    const base = Math.min(1000 * 2 ** (attempt - 1), 8000);
    return base + Math.floor(Math.random() * Math.min(500, base * 0.2 + 1));
}

function classifyResponse({ status, contentType, text, data }) {
    if (isChallengeText(text) || isChallengeText(contentType)) {
        return { ok: false, retryable: true, reason: 'DataDome challenge' };
    }

    if (status === 403 || status === 407 || status === 429 || status === 594 || status >= 500) {
        return { ok: false, retryable: true, reason: `HTTP ${status}` };
    }

    if (status < 200 || status >= 300) {
        return { ok: false, retryable: false, reason: `HTTP ${status}` };
    }

    if (!isRecord(data)) {
        return { ok: false, retryable: false, reason: 'response is not a JSON object' };
    }

    const { rows } = extractIntermediaries(data);
    if (!Array.isArray(rows)) {
        const redirectUrl = getField(data, 'redirectUrl');
        if (redirectUrl) {
            return { ok: true, retryable: false, reason: 'redirect' };
        }
        const keys = Object.keys(data).slice(0, 8).join(', ');
        return {
            ok: false,
            retryable: false,
            reason: `response has no intermediaries array (keys: ${keys || 'none'})`,
        };
    }

    return { ok: true, retryable: false, reason: 'ok' };
}

async function readResponse(response) {
    const text = await response.text();
    let data = null;
    if (text) {
        try {
            data = JSON.parse(text);
        } catch {
            data = null;
        }
    }
    return {
        status: response.status,
        contentType: response.headers.get('content-type') || '',
        retryAfter: response.headers.get('retry-after'),
        text,
        data,
    };
}

function createClient(profile, proxyUrl) {
    const options = {
        browser: profile,
        timeout: REQUEST_TIMEOUT_MS,
        ...(proxyUrl && { proxyUrl }),
    };

    try {
        return new Impit(options);
    } catch (error) {
        log.warning(`Browser profile "${profile}" is unavailable (${getErrorMessage(error)}); using chrome.`);
        return new Impit({ ...options, browser: 'chrome' });
    }
}

await Actor.init();

const isCloudRun = Actor.isAtHome();
const input = (await Actor.getInput()) || {};

const {
    startUrl: startUrlInput,
    start_url: startUrlAlias,
    results_wanted: resultsWantedRaw,
    intermediary_types: intermediaryTypesRaw,
    location: locationInput,
    filters: filtersInput,
    proxyConfiguration: proxyConfig,
} = input;

if (!startUrlInput && !startUrlAlias && !locationInput) {
    throw new Error('A SeLoger annuaire startUrl or location is required.');
}

const resultsWanted = toPositiveInteger(resultsWantedRaw, 20);
const countPerPage = DEFAULT_COUNT_PER_PAGE;
const explicitIntermediaryTypes = parseIntermediaryTypesInput(intermediaryTypesRaw);
const inputLocation = normalizeLocation(locationInput);
const startUrlFromInput =
    startUrlInput ||
    startUrlAlias ||
    (inputLocation.localityUrlPath ? toAbsoluteSelogerUrl(inputLocation.localityUrlPath) : undefined);

const proxyOptions = proxyConfig || (isCloudRun ? DEFAULT_PROXY_CONFIGURATION : undefined);
const proxyConfiguration = proxyOptions ? await Actor.createProxyConfiguration(proxyOptions) : undefined;

let proxySessionCounter = 0;
async function newProxySession() {
    if (!proxyConfiguration) return undefined;
    proxySessionCounter += 1;
    const sessionId = `slg_${Date.now().toString(36)}_${proxySessionCounter}`;
    try {
        return await proxyConfiguration.newUrl(sessionId);
    } catch (error) {
        throw new Error(`Could not create the configured proxy session: ${getErrorMessage(error)}`);
    }
}

let activeSession = null;
let profileCursor = 0;

async function requestPage(apiUrl, label) {
    let lastReason = 'unknown error';

    for (let attempt = 1; attempt <= PROFILE_SEQUENCE.length; attempt += 1) {
        let session = activeSession;

        if (!session) {
            const profile = PROFILE_SEQUENCE[profileCursor % PROFILE_SEQUENCE.length];
            const proxyUrl = await newProxySession();
            session = { client: createClient(profile, proxyUrl), profile };
            activeSession = session;
            log.debug(`${label}: using ${profile} profile${proxyUrl ? ' with a fresh proxy session' : ''}.`);
        }

        try {
            const response = await session.client.fetch(apiUrl, { headers: REQUEST_HEADERS });
            const parsed = await readResponse(response);
            const classification = classifyResponse(parsed);

            if (classification.ok) return { ok: true, data: parsed.data, profile: session.profile };
            if (!classification.retryable) {
                lastReason = classification.reason;
                log.debug(`${label}: stopping after HTTP ${parsed.status} (${classification.reason}).`);
                return { ok: false, fatal: true, status: parsed.status, reason: classification.reason };
            }

            lastReason = classification.reason;
            if (attempt === PROFILE_SEQUENCE.length) break;

            const waitMs = retryDelay(attempt, parseRetryAfter(parsed.retryAfter));
            log.debug(
                `${label}: ${classification.reason} on ${session.profile} (attempt ${attempt}/${PROFILE_SEQUENCE.length}); rotating profile and proxy session in ${Math.round(waitMs / 1000)}s.`,
            );
            activeSession = null;
            profileCursor += 1;
            await sleep(waitMs);
        } catch (error) {
            lastReason = getErrorMessage(error);
            if (attempt === PROFILE_SEQUENCE.length) break;
            const waitMs = retryDelay(attempt);
            log.debug(
                `${label}: request error on ${session.profile} (${lastReason}, attempt ${attempt}/${PROFILE_SEQUENCE.length}); rotating in ${Math.round(waitMs / 1000)}s.`,
            );
            activeSession = null;
            profileCursor += 1;
            await sleep(waitMs);
        }
    }

    return { ok: false, fatal: false, reason: lastReason };
}

let totalSaved = 0;
let pagesProcessed = 0;
let stopReason = 'completed';

try {
    const parsedUrl = parseStartUrl(startUrlFromInput);
    const filters = normalizeFilters(filtersInput, parsedUrl);
    let urlPath = inputLocation.localityUrlPath || parsedUrl.urlPath;
    const annuaireContext = {
        geoApiPlaceId: inputLocation.geoApiPlaceId || parsedUrl.geoApiPlaceId,
        geoApiPlaceType: inputLocation.geoApiPlaceType || parsedUrl.geoApiPlaceType,
        projectType: filters.projectType,
        intermediaryTypes: explicitIntermediaryTypes || filters.intermediaryTypes,
        totalResults: undefined,
    };
    const seenIntermediaryIds = new Set();

    log.info(
        `Start run | target=${resultsWanted} | page_size=${countPerPage} | types=${annuaireContext.intermediaryTypes.join(',')} | urlPath=${urlPath}`,
    );
    log.info(
        proxyConfiguration
            ? 'Proxy configuration enabled for directory requests.'
            : 'No proxy configured; SeLoger may deny the request.',
    );

    let pageNumber = 1;
    let redirectCount = 0;

    while (totalSaved < resultsWanted && pageNumber <= MAX_PAGES) {
        const apiUrl = buildApiUrl({
            urlPath,
            geoApiPlaceId: annuaireContext.geoApiPlaceId,
            geoApiPlaceType: annuaireContext.geoApiPlaceType,
            pageNumber,
            countPerPage,
            intermediaryTypes: annuaireContext.intermediaryTypes,
        });

        const result = await requestPage(apiUrl, `Intermediaries page ${pageNumber}`);

        if (!result.ok) {
            if (totalSaved === 0) {
                throw new Error(
                    `SeLoger intermediary search failed on page ${pageNumber}: ${result.reason}. ` +
                        'Check API_DISCOVERY.md for the verified request flow and profile matrix.',
                );
            }
            stopReason = `page ${pageNumber} failed: ${result.reason}`;
            log.warning(`${stopReason}. Keeping ${totalSaved} saved records.`);
            break;
        }

        pagesProcessed += 1;
        const apiData = result.data;
        const { rows: intermediariesRaw, key: rowsKey } = extractIntermediaries(apiData);
        const intermediaries = Array.isArray(intermediariesRaw) ? intermediariesRaw : [];

        if (rowsKey && rowsKey !== 'intermediaries') {
            log.warning(`Primary "intermediaries" key missing; using "${rowsKey}" from the response.`);
        }

        const redirectUrl = getField(apiData, 'redirectUrl');
        const totalResults =
            toPositiveInteger(getField(apiData, 'intermediariesCount'), undefined) ?? annuaireContext.totalResults;

        if (redirectUrl && intermediaries.length === 0 && redirectCount < MAX_REDIRECTS) {
            const redirectedPath = normalizeUrlPath(String(redirectUrl), undefined);
            if (redirectedPath && redirectedPath !== urlPath) {
                redirectCount += 1;
                urlPath = redirectedPath;
                log.info(`Following directory redirect to ${urlPath}.`);
                continue;
            }
        }

        const locality = getField(apiData, 'locality') || {};
        const localityPlace = getField(locality, 'place') || {};
        const breadcrumbRaw = getField(apiData, 'breadCrumb');
        const seoBlocksRaw = getField(apiData, 'seoBlocks');
        const breadcrumb = Array.isArray(breadcrumbRaw) ? breadcrumbRaw : [];
        const seoBlocks = Array.isArray(seoBlocksRaw) ? seoBlocksRaw : [];

        const resolvedPlaceId = getField(localityPlace, 'id');
        const resolvedPlaceType = getField(localityPlace, 'type');
        if (resolvedPlaceId) annuaireContext.geoApiPlaceId = String(resolvedPlaceId);
        if (resolvedPlaceType) annuaireContext.geoApiPlaceType = String(resolvedPlaceType);

        if (totalResults !== undefined) annuaireContext.totalResults = totalResults;

        if (intermediaries.length === 0) {
            log.info(`No intermediary rows returned for page ${pageNumber}.`);
            stopReason = 'no rows returned';
            break;
        }

        const records = [];
        for (const [index, intermediary] of intermediaries.entries()) {
            if (totalSaved + records.length >= resultsWanted) break;

            const intermediaryId = getField(intermediary, 'intermediaryId');
            if (!intermediaryId || seenIntermediaryIds.has(intermediaryId)) continue;

            let record;
            try {
                record = cleanData(
                    mapIntermediary(intermediary, {
                        pageNumber,
                        pageResultCount: intermediaries.length,
                        countPerPage,
                        rankOnPage: index + 1,
                        rankGlobal: (pageNumber - 1) * countPerPage + (index + 1),
                        totalResults: annuaireContext.totalResults,
                        localityUrlPath: getField(locality, 'urlPath'),
                        localityPlaceId: resolvedPlaceId,
                        localityPlaceType: resolvedPlaceType,
                        localityName: getField(localityPlace, 'name'),
                        localityPostalCode: getField(localityPlace, 'postalCode'),
                        breadcrumbCount: breadcrumb.length,
                        firstBreadcrumbLabel: getField(breadcrumb[0], 'label'),
                        seoBlocksCount: seoBlocks.length,
                        redirectUrl,
                        geoApiPlaceId: annuaireContext.geoApiPlaceId,
                        geoApiPlaceType: annuaireContext.geoApiPlaceType,
                        projectType: annuaireContext.projectType,
                        intermediaryTypes: annuaireContext.intermediaryTypes,
                        searchUrl: parsedUrl.normalizedUrl,
                    }),
                );
            } catch (error) {
                log.warning(
                    `Skipping malformed intermediary on page ${pageNumber}: ${getErrorMessage(error)}.`,
                );
                continue;
            }

            if (!record || Object.keys(record).length === 0) continue;

            seenIntermediaryIds.add(intermediaryId);
            records.push(record);
        }

        if (records.length > 0) {
            await Actor.pushData(records);
            totalSaved += records.length;
            log.info(`Saved ${records.length} items. Total: ${totalSaved}/${resultsWanted}.`);
        } else {
            log.info(`No new intermediary records to save on page ${pageNumber}.`);
        }

        if (intermediaries.length < countPerPage) {
            stopReason = 'last page reached';
            break;
        }

        pageNumber += 1;
    }

    if (totalSaved === 0 && stopReason === 'completed') {
        stopReason = 'no matching intermediaries';
        log.info('No intermediaries matched the requested filters.');
    }

    log.info(
        `Done | saved=${totalSaved} | pages=${pagesProcessed} | profile=${activeSession?.profile || 'none'} | stop_reason=${stopReason}`,
    );
    await Actor.exit();
} catch (error) {
    const message = getErrorMessage(error);
    log.error(`Run failed: ${message}.`);
    await Actor.fail(message);
}
