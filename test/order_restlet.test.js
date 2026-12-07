'use strict';

const record = require('N/record');
const search = require('N/search');
const runtime = require('N/runtime');
const { loadModule } = require('./helpers/amd');
const { validOrder, ITEM_ROWS } = require('./helpers/fixtures');

const PARAMS = {
    custscript_ecom_rl_currency_map: '{"USD":"1","EUR":"4"}',
    custscript_ecom_rl_subsidiary: '3',
    custscript_ecom_rl_ship_method: '77'
};

const searchesOfType = (type) => search.create.mock.calls.filter(([options]) => options.type === type);
const savedOfType = (type) => record.__saved().filter((rec) => rec.type === type);

describe('order_restlet', () => {
    let restlet;

    beforeEach(() => {
        restlet = loadModule('order_restlet');
        runtime.__setParams(PARAMS);
        search.__setResults('inventoryitem', ITEM_ROWS);
    });

    describe('POST', () => {
        test('creates customer and sales order and returns {status:"created"}', () => {
            const response = restlet.post(validOrder());

            const [customer] = savedOfType('customer');
            const [salesOrder] = savedOfType('salesorder');
            expect(response).toEqual({ status: 'created', internalId: salesOrder.id });

            expect(customer.isDynamic).toBe(true);
            expect(customer.values).toEqual({
                isperson: 'T',
                subsidiary: '3',
                firstname: 'Jane',
                lastname: 'Doe',
                email: 'jane.doe@example.com',
                currency: '1'
            });
            expect(salesOrder.isDynamic).toBe(true);
            expect(salesOrder.defaultValues).toEqual({ entity: customer.id });
        });

        test('sets header fields, channel, ship address subrecord and shipping cost', () => {
            restlet.post(validOrder());
            const [so] = savedOfType('salesorder');

            expect(so.values).toMatchObject({
                externalid: 'SHOP-shopify-1001',
                currency: '1',
                otherrefnum: '1001',
                custbody_source_channel: 'shopify',
                shipmethod: '77',
                shippingcost: 7.95
            });
            expect(so.values.trandate).toEqual(new Date(2026, 2, 15));
            expect(so.subrecords.shippingaddress.values).toEqual({
                country: 'US',
                addressee: 'Jane Doe',
                addr1: '100 Main St',
                addr2: 'Suite 5',
                city: 'Springfield',
                state: 'IL',
                zip: '62701'
            });
            expect(so.saveOptions).toEqual({ enableSourcing: true, ignoreMandatoryFields: false });
        });

        test('builds one item line per order item with a custom price level', () => {
            restlet.post(validOrder());
            const [so] = savedOfType('salesorder');
            expect(so.sublists.item).toEqual([
                { item: 501, quantity: 2, price: -1, rate: 19.9 },
                { item: 502, quantity: 1, price: -1, rate: 12.5 }
            ]);
        });

        test('reuses an existing customer found by email (no customer created)', () => {
            search.__setResults('customer', ({ filters }) =>
                filters[0][2] === 'jane.doe@example.com' ? [{ id: '42', values: {} }] : []
            );
            restlet.post(validOrder());
            expect(savedOfType('customer')).toHaveLength(0);
            expect(savedOfType('salesorder')[0].defaultValues).toEqual({ entity: 42 });
        });

        test('resolves all SKUs with ONE inventory item search', () => {
            const items = Array.from({ length: 3 }, (_, i) => ({ sku: ITEM_ROWS[i].values.itemid, quantity: 1, unitPrice: 5 }));
            items.push({ sku: 'tshirt-red-m', quantity: 4, unitPrice: 5 }); // same SKU, different case

            restlet.post(validOrder({ items }));

            const itemSearches = searchesOfType('inventoryitem');
            expect(itemSearches).toHaveLength(1);
            expect(itemSearches[0][0].filters).toEqual([
                ['isinactive', 'is', 'F'],
                'AND',
                [['itemid', 'is', 'TSHIRT-RED-M'], 'OR', ['itemid', 'is', 'MUG-BLUE'], 'OR', ['itemid', 'is', 'CAP-BLACK']]
            ]);
            expect(savedOfType('salesorder')[0].sublists.item.map((line) => line.item)).toEqual([501, 502, 503, 501]);
        });

        test('returns SKU_NOT_FOUND and writes nothing when a SKU is unknown', () => {
            const order = validOrder();
            order.items.push({ sku: 'GHOST-SKU', quantity: 1, unitPrice: 1 });

            expect(restlet.post(order)).toEqual({ status: 'error', code: 'SKU_NOT_FOUND', sku: 'GHOST-SKU' });
            expect(record.create).not.toHaveBeenCalled();
            expect(searchesOfType('customer')).toHaveLength(0);
        });

        test('is idempotent: an existing externalId returns {status:"duplicate"} without writing', () => {
            search.__setResults('salesorder', ({ filters }) =>
                filters[0][0] === 'externalidstring' && filters[0][2] === 'SHOP-shopify-1001' ? [{ id: '9001', values: {} }] : []
            );
            expect(restlet.post(validOrder())).toEqual({ status: 'duplicate', internalId: 9001 });
            expect(record.create).not.toHaveBeenCalled();
            expect(searchesOfType('inventoryitem')).toHaveLength(0);
        });

        test('answers "duplicate" when a concurrent request wins the race on save', () => {
            let salesOrderSearches = 0;
            search.__setResults('salesorder', () => (++salesOrderSearches === 1 ? [] : [{ id: '9002', values: {} }]));
            record.__setSaveHook((rec) => {
                if (rec.type === 'salesorder') {
                    throw Object.assign(new Error('Duplicate external id'), { name: 'DUP_RCRD' });
                }
            });

            expect(restlet.post(validOrder())).toEqual({ status: 'duplicate', internalId: 9002 });
        });

        test('rethrows a save failure that is not a duplicate (caller sees non-2xx and retries)', () => {
            record.__setSaveHook((rec) => {
                if (rec.type === 'salesorder') {
                    throw Object.assign(new Error('Please enter value(s) for: Department'), { name: 'USER_ERROR' });
                }
            });
            expect(() => restlet.post(validOrder())).toThrow('Please enter value(s) for: Department');
            expect(require('N/log').error).toHaveBeenCalledWith(
                expect.objectContaining({ title: '[order_restlet] POST failed' })
            );
        });

        test('returns VALIDATION with every problem and performs no search', () => {
            const order = validOrder({ shippingCost: -5 });
            order.customer.email = 'not-an-email';

            expect(restlet.post(order)).toEqual({
                status: 'error',
                code: 'VALIDATION',
                message: 'shippingCost must be a number >= 0; customer.email must be a valid email address'
            });
            expect(search.create).not.toHaveBeenCalled();
        });

        test('returns VALIDATION for a currency that is not configured', () => {
            expect(restlet.post(validOrder({ currency: 'JPY' }))).toEqual({
                status: 'error',
                code: 'VALIDATION',
                message: 'currency JPY is not enabled for this integration'
            });
        });

        test('throws (non-2xx) before writing anything when governance is low', () => {
            runtime.__setRemainingUsage(100);
            expect(() => restlet.post(validOrder())).toThrow(expect.objectContaining({ name: 'ECOM_GOVERNANCE_LOW' }));
            expect(record.create).not.toHaveBeenCalled();
        });

        test('answers a text/plain (string) request with a JSON string', () => {
            const response = restlet.post(JSON.stringify(validOrder()));
            expect(typeof response).toBe('string');
            expect(JSON.parse(response)).toEqual({ status: 'created', internalId: expect.any(Number) });
        });

        test('rejects malformed JSON as VALIDATION', () => {
            expect(JSON.parse(restlet.post('{"externalId":'))).toEqual({
                status: 'error',
                code: 'VALIDATION',
                message: 'request body is not valid JSON'
            });
        });
    });

    describe('GET', () => {
        test('returns the sync status of an existing order', () => {
            search.__setResults('salesorder', [
                { id: '9001', values: { tranid: 'SO1042', statusref: 'pendingFulfillment', custbody_source_channel: 'shopify' } }
            ]);
            expect(restlet.get({ externalId: 'SHOP-shopify-1001' })).toEqual({
                status: 'found',
                externalId: 'SHOP-shopify-1001',
                internalId: 9001,
                tranId: 'SO1042',
                orderStatus: 'pendingFulfillment',
                channel: 'shopify'
            });
        });

        test('returns not_found for an order that was never synced', () => {
            expect(restlet.get({ externalId: 'SHOP-magento-77' })).toEqual({ status: 'not_found', externalId: 'SHOP-magento-77' });
        });

        test('returns VALIDATION when externalId is missing or malformed', () => {
            expect(restlet.get({})).toMatchObject({ status: 'error', code: 'VALIDATION' });
            expect(restlet.get({ externalId: 'abc' })).toMatchObject({ status: 'error', code: 'VALIDATION' });
            expect(search.create).not.toHaveBeenCalled();
        });
    });
});
