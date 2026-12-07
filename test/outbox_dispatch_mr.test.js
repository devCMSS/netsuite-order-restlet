'use strict';

const nodeCrypto = require('node:crypto');
const record = require('N/record');
const https = require('N/https');
const crypto = require('N/crypto');
const runtime = require('N/runtime');
const log = require('N/log');
const { loadModule } = require('./helpers/amd');
const { mapContext, mrSummary } = require('./helpers/fixtures');

const NOW = Date.UTC(2026, 2, 15, 12, 0, 0);
const NOW_MIN = NOW / 60000;
const SECRET = 'callback-secret';
const PAYLOAD = { event: 'order.fulfilled', externalId: 'SHOP-magento-55', fulfillmentId: 3001 };

const outboxRow = (attempts = 0) => ({
    recordType: 'customrecord_ecom_outbox',
    id: '12',
    values: {
        internalid: [{ value: '12', text: '12' }],
        name: 'order.fulfilled:IF-3001',
        custrecord_ecob_payload: JSON.stringify(PAYLOAD),
        custrecord_ecob_attempts: String(attempts)
    }
});

const submittedValues = () => record.submitFields.mock.calls[0][0].values;

describe('outbox_dispatch_mr', () => {
    let mr;

    beforeEach(() => {
        jest.useFakeTimers({ now: NOW });
        mr = loadModule('outbox_dispatch_mr');
        crypto.__setSecret('custsecret_ecom_callback_hmac', SECRET);
        runtime.__setParams({
            custscript_ecom_od_callback_url: 'https://lambda.example.com/fulfillment',
            custscript_ecom_od_secret_id: 'custsecret_ecom_callback_hmac',
            custscript_ecom_od_max_attempts: '5'
        });
    });

    afterEach(() => jest.useRealTimers());

    test('getInputData selects PENDING/FAILED rows that are due, oldest first', () => {
        const input = mr.getInputData();
        expect(input.searchType).toBe('customrecord_ecom_outbox');
        expect(input.filters).toEqual([
            ['isinactive', 'is', 'F'],
            'AND',
            [['custrecord_ecob_status', 'is', 'PENDING'], 'OR', ['custrecord_ecob_status', 'is', 'FAILED']],
            'AND',
            ['custrecord_ecob_next_attempt_min', 'lessthanorequalto', NOW_MIN]
        ]);
        expect(input.columns[0]).toEqual({ name: 'internalid', sort: 'ASC' });
    });

    test('map: a 2xx response marks the row SENT', () => {
        https.post.mockReturnValueOnce({ code: 200, body: '{"ok":true}' });
        const ctx = mapContext('12', outboxRow(0));
        mr.map(ctx);

        expect(record.submitFields).toHaveBeenCalledWith({
            type: 'customrecord_ecom_outbox',
            id: '12',
            values: {
                custrecord_ecob_attempts: 1,
                custrecord_ecob_last_http_code: 200,
                custrecord_ecob_status: 'SENT',
                custrecord_ecob_last_error: ''
            }
        });
        expect(ctx.write).toHaveBeenCalledWith({ key: 'SENT', value: '12' });
    });

    test('map: POSTs the payload with a valid HMAC signature and the event key as idempotency key', () => {
        mr.map(mapContext('12', outboxRow(0)));

        const call = https.post.mock.calls[0][0];
        expect(call.url).toBe('https://lambda.example.com/fulfillment');
        expect(JSON.parse(call.body)).toEqual(PAYLOAD);
        expect(call.headers['X-Idempotency-Key']).toBe('order.fulfilled:IF-3001');
        expect(call.headers['X-ERP-Timestamp']).toBe(String(NOW / 1000));
        const expected = nodeCrypto.createHmac('sha256', SECRET).update(`${NOW / 1000}.${call.body}`).digest('hex');
        expect(call.headers['X-ERP-Signature']).toBe(`sha256=${expected}`);
    });

    test('map: a 5xx response marks the row FAILED and schedules a backoff retry', () => {
        https.post.mockReturnValueOnce({ code: 503, body: 'Service Unavailable' });
        const ctx = mapContext('12', outboxRow(2));
        mr.map(ctx);

        expect(submittedValues()).toEqual({
            custrecord_ecob_attempts: 3,
            custrecord_ecob_last_http_code: 503,
            custrecord_ecob_status: 'FAILED',
            custrecord_ecob_last_error: 'HTTP 503: Service Unavailable',
            custrecord_ecob_next_attempt_min: NOW_MIN + 20
        });
        expect(ctx.write).toHaveBeenCalledWith({ key: 'FAILED', value: '12' });
    });

    test('map: a network error (thrown by N/https) is recorded and retried', () => {
        https.post.mockImplementationOnce(() => {
            throw Object.assign(new Error('The request could not be completed in time'), { name: 'SSS_REQUEST_TIME_EXCEEDED' });
        });
        mr.map(mapContext('12', outboxRow(0)));

        expect(submittedValues()).toMatchObject({
            custrecord_ecob_attempts: 1,
            custrecord_ecob_last_http_code: '',
            custrecord_ecob_status: 'FAILED',
            custrecord_ecob_last_error: 'SSS_REQUEST_TIME_EXCEEDED: The request could not be completed in time',
            custrecord_ecob_next_attempt_min: NOW_MIN + 5
        });
    });

    test('map: the last allowed attempt failing marks the row DEAD', () => {
        https.post.mockReturnValueOnce({ code: 500, body: '' });
        const ctx = mapContext('12', outboxRow(4)); // max attempts = 5
        mr.map(ctx);

        expect(submittedValues().custrecord_ecob_status).toBe('DEAD');
        expect(submittedValues()).not.toHaveProperty('custrecord_ecob_next_attempt_min');
        expect(ctx.write).toHaveBeenCalledWith({ key: 'DEAD', value: '12' });
    });

    test('map: missing callback configuration fails the attempt without calling out', () => {
        runtime.__setParams({});
        mr.map(mapContext('12', outboxRow(0)));
        expect(https.post).not.toHaveBeenCalled();
        expect(submittedValues()).toMatchObject({
            custrecord_ecob_status: 'FAILED',
            custrecord_ecob_last_error: expect.stringContaining('custscript_ecom_od_callback_url')
        });
    });

    test('summarize logs per-status counts, stage errors and yields', () => {
        mr.summarize(
            mrSummary({
                output: [['SENT', '1'], ['SENT', '2'], ['FAILED', '3']],
                mapErrors: [['4', '{"name":"UNEXPECTED_ERROR"}']]
            })
        );
        expect(log.error).toHaveBeenCalledWith({
            title: '[outbox_dispatch_mr] map failed for outbox row 4',
            details: '{"name":"UNEXPECTED_ERROR"}'
        });
        expect(log.audit).toHaveBeenCalledWith({
            title: '[outbox_dispatch_mr] Dispatch finished',
            details: JSON.stringify({ counts: { SENT: 2, FAILED: 1 }, yields: 1, seconds: 42, usage: 120 })
        });
    });

    test('uses the default max attempts when the parameter is empty', () => {
        runtime.__setParams({
            custscript_ecom_od_callback_url: 'https://lambda.example.com/fulfillment',
            custscript_ecom_od_secret_id: 'custsecret_ecom_callback_hmac'
        });
        https.post.mockReturnValueOnce({ code: 500, body: '' });
        mr.map(mapContext('12', outboxRow(6))); // 7th attempt of the default 8
        expect(submittedValues().custrecord_ecob_status).toBe('FAILED');
    });
});
