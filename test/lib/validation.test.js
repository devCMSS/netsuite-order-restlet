'use strict';

const { loadModule } = require('../helpers/amd');
const { validOrder } = require('../helpers/fixtures');

const validation = loadModule('lib/validation');

const errorsFor = (order) => validation.validateOrder(order).errors;

describe('lib/validation', () => {
    describe('parseBody', () => {
        test('accepts an already-parsed object', () => {
            expect(validation.parseBody({ a: 1 })).toEqual({ ok: true, value: { a: 1 } });
        });

        test('parses a JSON string body (text/plain callers)', () => {
            expect(validation.parseBody('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
        });

        test.each([
            ['', 'request body is empty'],
            ['{not json', 'request body is not valid JSON'],
            ['[1,2]', 'request body must be a JSON object'],
            [null, 'request body must be a JSON object']
        ])('rejects %p', (body, message) => {
            expect(validation.parseBody(body)).toEqual({ ok: false, message });
        });
    });

    describe('validateOrder', () => {
        test('accepts a complete, valid order', () => {
            expect(validation.validateOrder(validOrder())).toEqual({ valid: true, errors: [] });
        });

        test('accepts an order without line2 and with a non-US country and no state', () => {
            const order = validOrder();
            delete order.shipTo.line2;
            order.shipTo.country = 'DE';
            delete order.shipTo.state;
            expect(validation.validateOrder(order).valid).toBe(true);
        });

        test('rejects an externalId that does not follow SHOP-<source>-<orderId>', () => {
            expect(errorsFor(validOrder({ externalId: 'ORDER-1001' }))).toEqual([
                'externalId must match SHOP-<source>-<orderId> (e.g. "SHOP-shopify-1001")'
            ]);
        });

        test('rejects an externalId whose prefix does not match source', () => {
            expect(errorsFor(validOrder({ externalId: 'SHOP-magento-1001' }))).toEqual([
                'externalId prefix does not match source "shopify"'
            ]);
        });

        test('rejects an unsupported source', () => {
            expect(errorsFor(validOrder({ source: 'woocommerce' }))).toContain('source must be one of: magento, shopify');
        });

        test.each(['2026-02-30', '2026-13-01', '15/03/2026', '', 20260315])('rejects orderDate %p', (orderDate) => {
            expect(errorsFor(validOrder({ orderDate }))).toEqual(['orderDate must be a valid date in YYYY-MM-DD format']);
        });

        test('accepts a leap day', () => {
            expect(validation.isValidIsoDate('2028-02-29')).toBe(true);
            expect(validation.isValidIsoDate('2027-02-29')).toBe(false);
        });

        test('rejects a currency that is not an ISO 4217 code', () => {
            expect(errorsFor(validOrder({ currency: 'usd' }))).toEqual(['currency must be an ISO 4217 code (e.g. "USD")']);
        });

        test('rejects an invalid customer email', () => {
            const order = validOrder();
            order.customer.email = 'jane.doe@';
            expect(errorsFor(order)).toEqual(['customer.email must be a valid email address']);
        });

        test('rejects missing and over-long customer names', () => {
            const order = validOrder();
            order.customer.firstName = '  ';
            order.customer.lastName = 'x'.repeat(33);
            expect(errorsFor(order)).toEqual([
                'customer.firstName is required',
                'customer.lastName must be at most 32 characters'
            ]);
        });

        test('requires shipTo.state for US and CA addresses', () => {
            const order = validOrder();
            order.shipTo.state = '';
            expect(errorsFor(order)).toEqual(['shipTo.state is required for country US']);
        });

        test('rejects a country that is not ISO alpha-2', () => {
            const order = validOrder();
            order.shipTo.country = 'USA';
            expect(errorsFor(order)).toEqual(['shipTo.country must be an ISO 3166-1 alpha-2 code (e.g. "US")']);
        });

        test('rejects an empty items array', () => {
            expect(errorsFor(validOrder({ items: [] }))).toEqual(['items must be a non-empty array']);
        });

        test('rejects more lines than the configured maximum', () => {
            const items = Array.from({ length: 201 }, (_, i) => ({ sku: `SKU-${i}`, quantity: 1, unitPrice: 1 }));
            expect(errorsFor(validOrder({ items }))).toEqual(['items must contain at most 200 lines']);
        });

        test('reports line-level problems with their index', () => {
            const items = [
                { sku: 'OK', quantity: 1, unitPrice: 1 },
                { sku: '', quantity: 1.5, unitPrice: -2 },
                { sku: 'ZERO', quantity: 0, unitPrice: '10' }
            ];
            expect(errorsFor(validOrder({ items }))).toEqual([
                'items[1].sku is required',
                'items[1].quantity must be a positive integer',
                'items[1].unitPrice must be a number >= 0',
                'items[2].quantity must be a positive integer',
                'items[2].unitPrice must be a number >= 0'
            ]);
        });

        test('rejects a negative or non-numeric shippingCost', () => {
            expect(errorsFor(validOrder({ shippingCost: -1 }))).toEqual(['shippingCost must be a number >= 0']);
            expect(errorsFor(validOrder({ shippingCost: '7.95' }))).toEqual(['shippingCost must be a number >= 0']);
        });

        test('collects every problem instead of stopping at the first', () => {
            const errors = errorsFor({ externalId: 'x', items: 'nope' });
            expect(errors.length).toBeGreaterThanOrEqual(7);
            expect(errors).toEqual(
                expect.arrayContaining(['customer must be an object', 'shipTo must be an object', 'items must be a non-empty array'])
            );
        });
    });
});
