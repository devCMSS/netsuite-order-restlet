'use strict';

const { loadModule } = require('../helpers/amd');
const { validOrder } = require('../helpers/fixtures');

const mapping = loadModule('lib/mapping');

describe('lib/mapping', () => {
    test('normalizeOrder lower-cases the email and trims strings', () => {
        const order = validOrder();
        order.customer.email = '  Jane.Doe@Example.COM ';
        order.items[0].sku = ' TSHIRT-RED-M ';
        delete order.shipTo.line2;
        const normalized = mapping.normalizeOrder(order);
        expect(normalized.customer.email).toBe('jane.doe@example.com');
        expect(normalized.items[0].sku).toBe('TSHIRT-RED-M');
        expect(normalized.shipTo.line2).toBe('');
    });

    test('parseExternalId splits source and storefront order id', () => {
        expect(mapping.parseExternalId('SHOP-magento-000123')).toEqual({ source: 'magento', orderId: '000123' });
        expect(mapping.parseExternalId('nope')).toBeNull();
    });

    test('toNetSuiteDate keeps the calendar day regardless of time zone', () => {
        const date = mapping.toNetSuiteDate('2026-03-15');
        expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2026, 2, 15]);
    });

    test('uniqueSkus de-duplicates case-insensitively and keeps the first spelling', () => {
        const items = [{ sku: 'mug-blue' }, { sku: 'MUG-BLUE' }, { sku: 'CAP' }];
        expect(mapping.uniqueSkus(items)).toEqual(['mug-blue', 'CAP']);
    });

    test('buildSkuFilters ORs every SKU inside a single filter expression', () => {
        expect(mapping.buildSkuFilters(['A', 'B', 'C'])).toEqual([
            ['isinactive', 'is', 'F'],
            'AND',
            [['itemid', 'is', 'A'], 'OR', ['itemid', 'is', 'B'], 'OR', ['itemid', 'is', 'C']]
        ]);
    });

    test('buildOrderLines maps SKUs to item ids, quantities and rates', () => {
        const index = mapping.indexItemsBySku([
            { id: '501', sku: 'TSHIRT-RED-M' },
            { id: '502', sku: 'mug-blue' }
        ]);
        const result = mapping.buildOrderLines(validOrder().items, index);
        expect(result).toEqual({
            lines: [
                { item: 501, quantity: 2, rate: 19.9 },
                { item: 502, quantity: 1, rate: 12.5 }
            ],
            missingSku: null
        });
    });

    test('buildOrderLines reports the first unknown SKU', () => {
        const index = mapping.indexItemsBySku([{ id: '501', sku: 'TSHIRT-RED-M' }]);
        expect(mapping.buildOrderLines(validOrder().items, index)).toEqual({ lines: [], missingSku: 'MUG-BLUE' });
    });

    test('chunk splits into fixed-size batches and rejects a bad size', () => {
        expect(mapping.chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
        expect(mapping.chunk([], 10)).toEqual([]);
        expect(() => mapping.chunk([1], 0)).toThrow('chunk size must be a positive integer');
    });

    test('lookupValue reads both select ([{value,text}]) and scalar lookup values', () => {
        const lookup = { type: [{ value: 'SalesOrd', text: 'Sales Order' }], memo: 'hi', empty: [] };
        expect(mapping.lookupValue(lookup, 'type')).toBe('SalesOrd');
        expect(mapping.lookupValue(lookup, 'memo')).toBe('hi');
        expect(mapping.lookupValue(lookup, 'empty')).toBe('');
        expect(mapping.lookupValue(lookup, 'missing')).toBe('');
    });
});
