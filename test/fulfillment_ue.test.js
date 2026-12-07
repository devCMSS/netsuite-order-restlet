'use strict';

const record = require('N/record');
const search = require('N/search');
const https = require('N/https');
const log = require('N/log');
const { loadModule } = require('./helpers/amd');

const UserEventType = { CREATE: 'create', EDIT: 'edit', DELETE: 'delete', XEDIT: 'xedit' };

function fulfillment({ id = 3001, createdFrom = '9001', trackingNumbers = ['1Z999AA10123456784'] } = {}) {
    return new record.MockRecord({
        type: 'itemfulfillment',
        id,
        values: { createdfrom: createdFrom },
        sublists: { package: trackingNumbers.map((number) => ({ packagetrackingnumber: number })) }
    });
}

const context = (type, newRecord = fulfillment()) => ({ type, UserEventType, newRecord });

describe('fulfillment_ue', () => {
    let ue;

    beforeEach(() => {
        ue = loadModule('fulfillment_ue');
        search.__setLookup('transaction', '9001', {
            type: [{ value: 'SalesOrd', text: 'Sales Order' }],
            externalid: [{ value: 'SHOP-shopify-1001', text: 'SHOP-shopify-1001' }],
            custbody_source_channel: 'shopify'
        });
    });

    test('on CREATE enqueues one outbox row with the fulfillment payload', () => {
        ue.afterSubmit(context(UserEventType.CREATE));

        const rows = record.__saved();
        expect(rows).toHaveLength(1);
        expect(rows[0].type).toBe('customrecord_ecom_outbox');
        expect(rows[0].values).toMatchObject({
            name: 'order.fulfilled:IF-3001',
            externalid: 'order.fulfilled:IF-3001',
            custrecord_ecob_status: 'PENDING',
            custrecord_ecob_attempts: 0
        });
        expect(JSON.parse(rows[0].values.custrecord_ecob_payload)).toEqual({
            event: 'order.fulfilled',
            eventId: 'order.fulfilled:IF-3001',
            externalId: 'SHOP-shopify-1001',
            source: 'shopify',
            orderId: '1001',
            salesOrderId: 9001,
            fulfillmentId: 3001,
            trackingNumbers: ['1Z999AA10123456784'],
            occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/)
        });
    });

    test('makes no HTTP call (delivery is the Map/Reduce job)', () => {
        ue.afterSubmit(context(UserEventType.CREATE));
        expect(https.post).not.toHaveBeenCalled();
        expect(https.get).not.toHaveBeenCalled();
    });

    test.each([UserEventType.EDIT, UserEventType.XEDIT, UserEventType.DELETE])('ignores %s events', (type) => {
        ue.afterSubmit(context(type));
        expect(record.create).not.toHaveBeenCalled();
        expect(search.lookupFields).not.toHaveBeenCalled();
    });

    test('skips sales orders that did not come from a storefront', () => {
        search.__setLookup('transaction', '9001', { type: [{ value: 'SalesOrd', text: 'Sales Order' }], custbody_source_channel: '' });
        ue.afterSubmit(context(UserEventType.CREATE));
        expect(record.create).not.toHaveBeenCalled();
    });

    test('skips fulfillments created from a transfer order', () => {
        search.__setLookup('transaction', '9001', { type: [{ value: 'TrnfrOrd', text: 'Transfer Order' }], custbody_source_channel: 'shopify' });
        ue.afterSubmit(context(UserEventType.CREATE));
        expect(record.create).not.toHaveBeenCalled();
    });

    test('logs (and does not throw) when the outbox row cannot be saved', () => {
        record.__setSaveHook(() => {
            throw Object.assign(new Error('A record with this external id already exists'), { name: 'DUP_RCRD' });
        });
        expect(() => ue.afterSubmit(context(UserEventType.CREATE))).not.toThrow();
        expect(log.error).toHaveBeenCalledWith({
            title: '[fulfillment_ue] Could not enqueue fulfillment notification',
            details: expect.stringContaining('DUP_RCRD')
        });
    });
});
