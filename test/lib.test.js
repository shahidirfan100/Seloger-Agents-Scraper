import { describe, expect, it } from 'vitest';

import {
    buildApiUrl,
    classifyResponse,
    intermediaryKey,
    mapIntermediary,
    normalizeRedirectPath,
    parseIntermediaryTypes,
    parseStartUrl,
    resolveDirectoryRedirect,
    resolveStartUrl,
} from '../src/lib.js';

describe('parseStartUrl', () => {
    it('reads the annuaire path and hash types', () => {
        const parsed = parseStartUrl(
            'https://www.seloger.com/annuaire/paris-75000/#intermediaryTypes=1&intermediaryTypes=2&intermediaryTypes=3&intermediaryTypes=5',
        );
        expect(parsed.urlPath).toBe('/annuaire/paris-75000/');
        expect(parsed.intermediaryTypes).toEqual([1, 2, 3, 5]);
    });

    it('defaults to all four types', () => {
        expect(parseStartUrl('https://www.seloger.com/annuaire/lyon-69000/').intermediaryTypes).toEqual([1, 2, 3, 5]);
    });

    it('rejects non-annuaire URLs', () => {
        expect(() => parseStartUrl('https://www.seloger.com/annonces/paris/')).toThrow(/annuaire/);
    });
});

describe('parseIntermediaryTypes', () => {
    it('parses comma lists and removes duplicates', () => {
        expect(parseIntermediaryTypes('1, 2,2,5')).toEqual([1, 2, 5]);
    });
});

describe('buildApiUrl', () => {
    it('repeats intermediaryTypes and keeps a fixed page size', () => {
        const url = new URL(
            buildApiUrl({
                urlPath: '/annuaire/paris-75000/',
                pageNumber: 2,
                countPerPage: 100,
                intermediaryTypes: [1, 2, 3, 5],
            }),
        );
        expect(url.pathname).toBe('/slr_idb/api/v4/intermediaries');
        expect(url.searchParams.getAll('intermediaryTypes')).toEqual(['1', '2', '3', '5']);
        expect(url.searchParams.get('countPerPage')).toBe('100');
        expect(url.searchParams.get('page')).toBe('2');
        expect(url.searchParams.get('urlPath')).toBe('/annuaire/paris-75000/');
    });
});

describe('mapIntermediary', () => {
    it('maps a real API row to the dataset fields', () => {
        const record = mapIntermediary(
            {
                intermediaryId: 680759,
                id: '538765',
                idRcu: 'RC-1900821',
                origin: 'SELOGER',
                intermediaryType: 1,
                name: 'Chazalie',
                url: '/professionnels-immobilier/B8KNUnocA5KBp6NW8GfRh8',
                logo: { alt: 'Logo du pro Chazalie' },
                rating: { value: 4.5, reviewsCount: 12 },
                properties: { sellCount: 3, rentCount: 1, soldCount: 0, proSelectionCount: 2 },
            },
            {
                pageNumber: 1,
                pageResultCount: 100,
                countPerPage: 100,
                rankOnPage: 1,
                rankGlobal: 1,
                totalResults: 3290,
                intermediaryTypes: [1, 2, 3, 5],
                projectType: '1',
                searchUrl: 'https://www.seloger.com/annuaire/paris-75000/',
            },
        );
        expect(record).toMatchObject({
            intermediary_id: 680759,
            name: 'Chazalie',
            intermediary_type_label: 'Real estate agency',
            profile_url: 'https://www.seloger.com/professionnels-immobilier/B8KNUnocA5KBp6NW8GfRh8',
            rating_value: 4.5,
            rating_reviews_count: 12,
            sell_count: 3,
            total_results: 3290,
            rank_global: 1,
        });
        expect(record.description).toBeUndefined();
    });
});

describe('classifyResponse', () => {
    it('treats a DataDome body as retryable', () => {
        expect(
            classifyResponse({ status: 403, text: '{"url":"https://geo.captcha-delivery.com/captcha/"}' }),
        ).toMatchObject({
            kind: 'retry',
        });
    });

    it('treats the x-datadome header as retryable', () => {
        expect(classifyResponse({ status: 200, text: '{}', datadome: 'protected' })).toMatchObject({ kind: 'retry' });
    });

    it('accepts a JSON page with intermediaries', () => {
        expect(classifyResponse({ status: 200, text: '{"intermediaries":[]}' })).toMatchObject({ kind: 'ok' });
    });

    it('flags an unknown 4xx as fatal', () => {
        expect(classifyResponse({ status: 404, text: 'not found' })).toMatchObject({ kind: 'fatal' });
    });
});

describe('normalizeRedirectPath', () => {
    it('keeps only annuaire redirects', () => {
        expect(normalizeRedirectPath('/annuaire/agences-immobilieres/paris-75000/')).toBe(
            '/annuaire/agences-immobilieres/paris-75000/',
        );
        expect(normalizeRedirectPath('/annonces/paris/')).toBeUndefined();
    });
});

describe('resolveStartUrl', () => {
    it('uses the documented prefill when an API run omits the URL', () => {
        expect(parseStartUrl(resolveStartUrl({})).urlPath).toBe('/annuaire/paris-75000/');
    });

    it('preserves legacy input and rejects explicitly invalid input', () => {
        const legacy = '/annuaire/lyon-69000/';
        expect(resolveStartUrl({ start_url: legacy })).toBe(legacy);
        expect(() => parseStartUrl(resolveStartUrl({ startUrl: '' }))).toThrow(/required/);
    });
});

describe('resolveDirectoryRedirect', () => {
    it('follows a supported canonical directory path', () => {
        expect(resolveDirectoryRedirect('/annuaire/paris/', '/annuaire/paris-75000/', 0)).toBe(
            '/annuaire/paris-75000/',
        );
    });

    it('rejects invalid, self and exhausted redirects rather than returning empty success', () => {
        expect(() => resolveDirectoryRedirect('/annuaire/paris/', '/other/', 0)).toThrow(/invalid/);
        expect(() => resolveDirectoryRedirect('/annuaire/paris/', '/annuaire/paris/', 0)).toThrow(/did not resolve/);
        expect(() => resolveDirectoryRedirect('/annuaire/paris/', '/annuaire/paris-75000/', 2)).toThrow(
            /did not resolve/,
        );
    });
});

describe('intermediaryKey', () => {
    it('deduplicates numeric and string IDs without changing saved IDs', () => {
        expect(new Set([1000, '1000', ' 1000 ', 1001].map(intermediaryKey)).size).toBe(2);
        expect(intermediaryKey(undefined)).toBe('');
        expect(intermediaryKey(' ')).toBe('');
    });
});
