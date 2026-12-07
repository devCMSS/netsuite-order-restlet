'use strict';

/** Test data. All people, emails and addresses are fictitious (example.com). */

function validOrder(overrides = {}) {
    return {
        externalId: 'SHOP-shopify-1001',
        orderDate: '2026-03-15',
        currency: 'USD',
        customer: { email: 'Jane.Doe@Example.com', firstName: 'Jane', lastName: 'Doe' },
        shipTo: {
            name: 'Jane Doe',
            line1: '100 Main St',
            line2: 'Suite 5',
            city: 'Springfield',
            state: 'IL',
            zip: '62701',
            country: 'US'
        },
        items: [
            { sku: 'TSHIRT-RED-M', quantity: 2, unitPrice: 19.9 },
            { sku: 'MUG-BLUE', quantity: 1, unitPrice: 12.5 }
        ],
        shippingCost: 7.95,
        source: 'shopify',
        ...overrides
    };
}

/** Inventory item rows as returned by the SKU search. */
const ITEM_ROWS = [
    { id: '501', values: { itemid: 'TSHIRT-RED-M' } },
    { id: '502', values: { itemid: 'MUG-BLUE' } },
    { id: '503', values: { itemid: 'CAP-BLACK' } }
];

/**
 * Build a Map/Reduce summary object with the iterator shape NetSuite uses.
 *
 * @param {Object} options
 * @param {Array<[string, string]>} [options.mapErrors] key/error pairs
 * @param {Array<[string, string]>} [options.output] key/value pairs
 * @param {*} [options.inputError]
 */
function mrSummary({ mapErrors = [], output = [], inputError = null } = {}) {
    const iterable = (pairs) => ({
        iterator: () => ({
            each(callback) {
                for (const [key, value] of pairs) {
                    if (callback(key, value) === false) {
                        break;
                    }
                }
            }
        })
    });
    return {
        inputSummary: { error: inputError },
        mapSummary: { errors: iterable(mapErrors) },
        reduceSummary: { errors: iterable([]) },
        output: iterable(output),
        yields: 1,
        seconds: 42,
        usage: 120,
        concurrency: 1
    };
}

/** Map stage context: value is serialized the way NetSuite serializes it. */
function mapContext(key, value) {
    return { key: String(key), value: JSON.stringify(value), write: jest.fn() };
}

module.exports = { validOrder, ITEM_ROWS, mrSummary, mapContext };
