import inputSchema from '../.actor/input_schema.json' with { type: 'json' };

export const API_ORIGIN = 'https://www.seloger.com';
export const API_PATH = '/slr_idb/api/v4/intermediaries';
export const DEFAULT_COUNT_PER_PAGE = 100;
export const MAX_PAGES = 500;
export const MAX_REDIRECTS = 2;
export const DEFAULT_PROXY_CONFIGURATION = {
    useApifyProxy: true,
    apifyProxyGroups: ['UNBLOCKER'],
};
export const REQUEST_HEADERS = {
    accept: 'application/json',
    'accept-language': 'fr-FR,fr;q=0.9',
    'x-business-unit': '1',
};

export const INTERMEDIARY_TYPE_LABELS = {
    1: 'Real estate agency',
    2: 'Independent consultant',
    3: 'Property developer',
    5: 'Property administrator',
};

export function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function getField(record, ...names) {
    if (!isRecord(record)) return undefined;
    for (const name of names) {
        const value = record[name];
        if (value !== undefined && value !== null) return value;
    }
    const lowered = new Map(Object.keys(record).map((key) => [key.toLowerCase(), record[key]]));
    for (const name of names) {
        const value = lowered.get(name.toLowerCase());
        if (value !== undefined && value !== null) return value;
    }
    return undefined;
}

export function toPositiveInteger(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return fallback;
    return Math.floor(number);
}

export function parseIntermediaryTypes(value) {
    const raw = Array.isArray(value) ? value : [value];
    const types = raw
        .flatMap((entry) => String(entry ?? '').split(','))
        .map((entry) => Number(entry.trim()))
        .filter((entry) => Number.isInteger(entry) && entry > 0);
    const unique = [...new Set(types)];
    return unique.length > 0 ? unique : [1, 2, 3, 5];
}

export function resolveStartUrl(input) {
    return input.startUrl ?? input.start_url ?? inputSchema.properties.startUrl.default;
}

export function parseStartUrl(rawUrl) {
    if (!rawUrl) throw new Error('A SeLoger annuaire startUrl is required.');

    let url;
    try {
        url = new URL(String(rawUrl), API_ORIGIN);
    } catch {
        throw new Error(`Invalid startUrl: ${rawUrl}`);
    }

    if (!/(^|\.)seloger\.com$/i.test(url.hostname)) {
        throw new Error('startUrl must point to seloger.com.');
    }
    if (!url.pathname.startsWith('/annuaire/')) {
        throw new Error(
            'startUrl must be a SeLoger annuaire URL, for example https://www.seloger.com/annuaire/paris-75000/',
        );
    }

    const urlPath = `${url.pathname.replace(/\/+$/, '')}/`;
    const hashTypes = new URLSearchParams(url.hash.replace(/^#/, '')).getAll('intermediaryTypes');
    const queryTypes = url.searchParams.getAll('intermediaryTypes');
    const intermediaryTypes = parseIntermediaryTypes([...hashTypes, ...queryTypes]);

    return {
        urlPath,
        intermediaryTypes,
        normalizedUrl: `${API_ORIGIN}${urlPath}${url.hash}`,
    };
}

export function normalizeRedirectPath(redirectUrl) {
    try {
        const url = new URL(String(redirectUrl), API_ORIGIN);
        if (!url.pathname.startsWith('/annuaire/')) return undefined;
        return `${url.pathname.replace(/\/+$/, '')}/`;
    } catch {
        return undefined;
    }
}

export function resolveDirectoryRedirect(currentPath, redirectUrl, redirectCount) {
    const nextPath = normalizeRedirectPath(redirectUrl);
    if (!nextPath) throw new Error('SeLoger returned an invalid directory redirect.');
    if (nextPath === currentPath || redirectCount >= MAX_REDIRECTS) {
        throw new Error('SeLoger directory redirects did not resolve to a results page.');
    }
    return nextPath;
}

export function buildApiUrl({ urlPath, pageNumber, countPerPage, intermediaryTypes }) {
    const params = new URLSearchParams();
    params.set('urlPath', urlPath);
    for (const type of intermediaryTypes) params.append('intermediaryTypes', String(type));
    params.set('countPerPage', String(countPerPage));
    params.set('page', String(pageNumber));
    return `${API_ORIGIN}${API_PATH}?${params.toString()}`;
}

export function extractIntermediaries(payload) {
    if (!isRecord(payload)) return [];
    for (const key of ['intermediaries', 'intermediariesList', 'results', 'items', 'data']) {
        const value = getField(payload, key);
        if (Array.isArray(value)) return value;
    }
    return [];
}

export function cleanData(value) {
    if (value === null || value === undefined || value === '') return undefined;
    if (Array.isArray(value)) {
        const cleaned = value.map(cleanData).filter((entry) => entry !== undefined);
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

export function intermediaryKey(value) {
    return value && (typeof value === 'number' || typeof value === 'string') ? String(value).trim() : '';
}

export function mapIntermediary(intermediary, context) {
    const intermediaryType = getField(intermediary, 'intermediaryType');
    const properties = getField(intermediary, 'properties') || {};
    const logo = getField(intermediary, 'logo') || {};
    const rating = getField(intermediary, 'rating') || {};

    return cleanData({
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
    });
}

export function toAbsoluteSelogerUrl(path) {
    if (!path) return undefined;
    try {
        return new URL(String(path), API_ORIGIN).toString();
    } catch {
        return undefined;
    }
}

export function isCaptchaBody(text) {
    return typeof text === 'string' && (text.includes('captcha-delivery') || text.includes('datadome'));
}

export function parseRetryAfter(value, now = Date.now()) {
    const raw = String(value || '').trim();
    if (!raw) return undefined;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
    const timestamp = Date.parse(raw);
    if (Number.isFinite(timestamp)) return Math.min(Math.max(0, timestamp - now), 30_000);
    return undefined;
}

export function retryDelay(attempt, retryAfterMs) {
    if (retryAfterMs !== undefined) return retryAfterMs;
    const base = Math.min(2000 * 2 ** (attempt - 1), 8000);
    return base + Math.floor(Math.random() * 500);
}

export function classifyResponse({ status, text, datadome }) {
    if (isCaptchaBody(text) || datadome === 'protected') {
        return { kind: 'retry', reason: 'DataDome captcha challenge' };
    }
    if (status === 403 || status === 407 || status === 429 || status === 594 || status >= 500) {
        return { kind: 'retry', reason: `HTTP ${status}` };
    }
    if (status < 200 || status >= 300) {
        return { kind: 'fatal', reason: `HTTP ${status}` };
    }

    let data;
    try {
        data = JSON.parse(text);
    } catch {
        return { kind: 'fatal', reason: 'response is not JSON' };
    }
    if (!isRecord(data)) return { kind: 'fatal', reason: 'response is not a JSON object' };

    if (Array.isArray(getField(data, 'intermediaries'))) return { kind: 'ok', data };
    if (getField(data, 'redirectUrl')) return { kind: 'redirect', data };

    const keys = Object.keys(data).slice(0, 8).join(', ');
    return { kind: 'fatal', reason: `response has no intermediaries array (keys: ${keys || 'none'})` };
}
