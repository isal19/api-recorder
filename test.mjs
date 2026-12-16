import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    DEFAULT_SETTINGS,
    buildGroupedRows,
    buildRawRows,
    decodeWebRequestBody,
    maskUrl,
    shouldCaptureRequest
} from './core.js';
import { buildCsvString, buildXlsxBytes } from './xlsx-browser.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));

test('manifest.json is valid Manifest V3 and all referenced files exist', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.background.service_worker, 'background.js');
    assert.equal(manifest.action.default_popup, 'popup.html');

    const filesToCheck = [
        manifest.background.service_worker,
        manifest.action.default_popup,
        ...manifest.content_scripts.flatMap(cs => cs.js),
        ...Object.values(manifest.icons)
    ];

    for (const rel of filesToCheck) {
        assert.equal(fs.existsSync(path.join(DIR, rel)), true, `Missing referenced file: ${rel}`);
    }
});

test('shouldCaptureRequest filters by base URL, excludes OPTIONS and exclude patterns', () => {
    const settings = { ...DEFAULT_SETTINGS, exclude: '/feature-flags/' };
    assert.equal(
        shouldCaptureRequest({
            url: 'https://beta.wapi.ruparupastg.my.id/v2/auth/check',
            method: 'POST',
            type: 'xmlhttprequest',
            settings
        }),
        true
    );
    assert.equal(
        shouldCaptureRequest({
            url: 'https://beta.payment.ruparupastg.my.id/wapi/v3/auth/init',
            method: 'GET',
            type: 'xmlhttprequest',
            settings
        }),
        true
    );
    assert.equal(
        shouldCaptureRequest({
            url: 'https://beta.wapi.ruparupastg.my.id/v2/auth/check',
            method: 'OPTIONS',
            type: 'xmlhttprequest',
            settings
        }),
        false
    );
    assert.equal(
        shouldCaptureRequest({
            url: 'https://beta.wapi.ruparupastg.my.id/feature-flags/denev_web',
            method: 'POST',
            type: 'xmlhttprequest',
            settings
        }),
        false
    );
    assert.equal(
        shouldCaptureRequest({
            url: 'https://www.google-analytics.com/g/collect',
            method: 'POST',
            type: 'fetch',
            settings
        }),
        false
    );
});

test('maskUrl and decodeWebRequestBody redact tokens and passwords', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig456';
    assert.equal(
        maskUrl(`https://beta.wapi.ruparupastg.my.id/inbox/count?token=${jwt}`, true),
        'https://beta.wapi.ruparupastg.my.id/inbox/count?token=<token_masked>'
    );

    const rawBytes = new TextEncoder().encode(
        JSON.stringify({ identifier: 'user@example.com', password: 'secret' })
    );
    const decoded = decodeWebRequestBody({ raw: [{ bytes: rawBytes.buffer }] });
    assert.deepEqual(JSON.parse(decoded), { identifier: 'user@example.com', password: '***' });
});

test('buildGroupedRows, buildCsvString, and buildXlsxBytes generate valid exports', async () => {
    const steps = [
        {
            stepNumber: 1,
            action: 'Click "Lanjutkan"',
            phase: 'On Click',
            pageUrl: 'https://beta.m.ruparupastg.my.id/auth/login'
        },
        {
            stepNumber: 2,
            action: 'Click "Keranjang"',
            phase: 'On Click',
            pageUrl: 'https://beta.m.ruparupastg.my.id/p/sample.html'
        }
    ];
    const requests = [
        {
            stepNumber: 1,
            action: 'Click "Lanjutkan"',
            phase: 'On Click',
            pageUrl: 'https://beta.m.ruparupastg.my.id/auth/login',
            baseUrl: 'https://beta.wapi.ruparupastg.my.id/',
            method: 'POST',
            endpointPath: '/v2/auth/check',
            fullUrl: 'https://beta.wapi.ruparupastg.my.id/v2/auth/check',
            status: '200',
            resourceType: 'xmlhttprequest',
            durationMs: 110,
            timestamp: '2026-12-16T04:00:00.000Z'
        },
        {
            stepNumber: 1,
            action: 'Click "Lanjutkan"',
            phase: 'On Click',
            pageUrl: 'https://beta.m.ruparupastg.my.id/auth/login',
            baseUrl: 'https://beta.wapi.ruparupastg.my.id/',
            method: 'POST',
            endpointPath: '/v2/auth/check',
            fullUrl: 'https://beta.wapi.ruparupastg.my.id/v2/auth/check',
            status: '200',
            resourceType: 'xmlhttprequest',
            durationMs: 90,
            timestamp: '2026-12-16T04:00:01.000Z'
        }
    ];

    const grouped = buildGroupedRows(steps, requests, false);
    assert.equal(grouped.length, 2);
    assert.equal(grouped[0].Calls, '2x');
    assert.equal(grouped[0]['Avg Duration (ms)'], 100);
    assert.equal(grouped[1].Status, 'NONE');
    assert.equal(grouped[1].Calls, '0x');

    const raw = buildRawRows(requests, false);
    assert.equal(raw.length, 2);

    const csv = buildCsvString(grouped);
    assert.ok(csv.startsWith('\uFEFFNo,Step,Action,'));
    assert.ok(csv.includes('"Click ""Lanjutkan"""'));

    const xlsxBytes = await buildXlsxBytes([
        { name: 'Grouped by Action', rows: grouped },
        { name: 'Raw Timeline', rows: raw }
    ]);
    assert.ok(xlsxBytes instanceof Uint8Array);
    assert.equal(xlsxBytes[0], 0x50);
    assert.equal(xlsxBytes[1], 0x4b);
    assert.equal(xlsxBytes[2], 0x03);
    assert.equal(xlsxBytes[3], 0x04);
});
