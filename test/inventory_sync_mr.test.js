'use strict';

const nodeCrypto = require('node:crypto');
const search = require('N/search');
const https = require('N/https');
const crypto = require('N/crypto');
const runtime = require('N/runtime');
const log = require('N/log');
const { loadModule } = require('./helpers/amd');
const { mapContext, mrSummary } = require('./helpers/fixtures');

const SECRET = 'inventory-secret';
const BASE_PARAMS = {
    custscript_ecom_inv_endpoint_url: 'https://lambda.example.com/inventory',
    custscript_ecom_inv_secret_id: 'custsecret_ecom_inventory_hmac'
};

const inventoryRows = (count) =>
    Array.from({ length: count }, (_, i) => ({
        id: String(10000 + i),
        values: { itemid: `SKU-${String(i).padStart(5, '0')}`, quantityavailable: String(i % 7) }
    }));

const batch = (overrides = {}) => ({
    runId: '2026-03-15T12:00:00.000Z',
    batchNumber: 2,
    totalBatches: 3,
    items: [
        { sku: 'SKU-1', available: 4 },
        { sku: 'SKU-2', available: 0 }
    ],
    ...overrides
});

describe('inventory_sync_mr', () => {
    let mr;

    beforeEach(() => {
        mr = loadModule('inventory_sync_mr');
        crypto.__setSecret('custsecret_ecom_inventory_hmac', SECRET);
        runtime.__setParams({ ...BASE_PARAMS, custscript_ecom_inv_batch_size: '100' });
    });

    test('exports a retry policy for failed batches', () => {
        expect(mr.config).toEqual({ retryCount: 2, exitOnError: false });
    });

    test('getInputData pages the search (1,000 per page) and groups rows into batches', () => {
        search.__setResults('inventoryitem', inventoryRows(2350));
        const batches = mr.getInputData();

        expect(search.__pageFetches()).toBe(3);
        expect(batches).toHaveLength(24); // ceil(2350 / 100)
        expect(batches[0]).toMatchObject({ batchNumber: 1, totalBatches: 24 });
        expect(batches[0].items).toHaveLength(100);
        expect(batches[23].items).toHaveLength(50);
        expect(batches[0].items[3]).toEqual({ sku: 'SKU-00003', available: 3 });
        expect(new Set(batches.map((b) => b.runId)).size).toBe(1);
    });

    test('never publishes negative or empty quantities', () => {
        search.__setResults('inventoryitem', [
            { id: '1', values: { itemid: 'NEG', quantityavailable: '-3' } },
            { id: '2', values: { itemid: 'EMPTY', quantityavailable: '' } }
        ]);
        const [only] = mr.getInputData();
        expect(only.items).toEqual([
            { sku: 'NEG', available: 0 },
            { sku: 'EMPTY', available: 0 }
        ]);
    });

    test('clamps the batch size parameter to the maximum of 500', () => {
        runtime.__setParams({ ...BASE_PARAMS, custscript_ecom_inv_batch_size: '5000' });
        search.__setResults('inventoryitem', inventoryRows(1200));
        expect(mr.getInputData().map((b) => b.items.length)).toEqual([500, 500, 200]);
    });

    test('loads the configured saved search instead of building one', () => {
        runtime.__setParams({ ...BASE_PARAMS, custscript_ecom_inv_saved_search: 'customsearch_ecom_inventory' });
        search.__setSavedSearch('customsearch_ecom_inventory', 'item', inventoryRows(10));

        const batches = mr.getInputData();
        expect(search.load).toHaveBeenCalledWith({ id: 'customsearch_ecom_inventory' });
        expect(search.create).not.toHaveBeenCalled();
        expect(batches).toHaveLength(1);
    });

    test('governance guard stops paging early and logs it', () => {
        search.__setResults('inventoryitem', inventoryRows(5000)); // 5 pages
        let budget = 1000;
        runtime.__setRemainingUsage(() => {
            budget -= 300; // each check sees the budget shrinking
            return budget;
        });

        const batches = mr.getInputData();
        expect(search.__pageFetches()).toBe(2);
        expect(batches.reduce((sum, b) => sum + b.items.length, 0)).toBe(2000);
        expect(log.audit).toHaveBeenCalledWith(
            expect.objectContaining({ title: '[inventory_sync_mr] Stopping early: governance low' })
        );
    });

    test('map POSTs one signed batch with a per-batch idempotency key', () => {
        const ctx = mapContext('1', batch());
        mr.map(ctx);

        expect(https.post).toHaveBeenCalledTimes(1);
        const call = https.post.mock.calls[0][0];
        expect(call.url).toBe('https://lambda.example.com/inventory');
        expect(JSON.parse(call.body)).toEqual({
            source: 'netsuite',
            runId: '2026-03-15T12:00:00.000Z',
            batchNumber: 2,
            totalBatches: 3,
            items: batch().items
        });
        expect(call.headers['X-Idempotency-Key']).toBe('inventory:2026-03-15T12:00:00.000Z:2');
        const ts = call.headers['X-ERP-Timestamp'];
        const expected = nodeCrypto.createHmac('sha256', SECRET).update(`${ts}.${call.body}`).digest('hex');
        expect(call.headers['X-ERP-Signature']).toBe(`sha256=${expected}`);
        expect(ctx.write).toHaveBeenCalledWith({ key: 'pushed', value: '2' });
    });

    test('map throws on a non-2xx response so the framework retries the batch', () => {
        https.post.mockReturnValueOnce({ code: 502, body: 'Bad Gateway' });
        const ctx = mapContext('1', batch());
        expect(() => mr.map(ctx)).toThrow(expect.objectContaining({ name: 'ECOM_INVENTORY_PUSH_FAILED' }));
        expect(ctx.write).not.toHaveBeenCalled();
    });

    test('map refuses to run without endpoint configuration', () => {
        runtime.__setParams({});
        expect(() => mr.map(mapContext('1', batch()))).toThrow(expect.objectContaining({ name: 'ECOM_CONFIG_MISSING' }));
        expect(https.post).not.toHaveBeenCalled();
    });

    test('summarize totals pushed items and reports failed batches', () => {
        mr.summarize(
            mrSummary({
                output: [['pushed', '100'], ['pushed', '40']],
                mapErrors: [['2', '{"name":"ECOM_INVENTORY_PUSH_FAILED"}']]
            })
        );
        expect(log.error).toHaveBeenCalledWith({
            title: '[inventory_sync_mr] Batch 2 failed after retries',
            details: '{"name":"ECOM_INVENTORY_PUSH_FAILED"}'
        });
        expect(log.audit).toHaveBeenCalledWith({
            title: '[inventory_sync_mr] Inventory sync finished',
            details: JSON.stringify({ pushedBatches: 2, pushedItems: 140, failedBatches: 1, yields: 1, seconds: 42 })
        });
    });
});
