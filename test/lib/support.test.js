'use strict';

const nodeCrypto = require('node:crypto');
const runtime = require('N/runtime');
const log = require('N/log');
const https = require('N/https');
const crypto = require('N/crypto');
const { loadModule } = require('../helpers/amd');

describe('lib/governance', () => {
    const governance = loadModule('lib/governance');

    test('hasRemaining compares against the current script usage', () => {
        runtime.__setRemainingUsage(250);
        expect(governance.hasRemaining(200)).toBe(true);
        expect(governance.hasRemaining(300)).toBe(false);
    });

    test('assertRemaining throws ECOM_GOVERNANCE_LOW when the budget is too small', () => {
        runtime.__setRemainingUsage(40);
        expect(() => governance.assertRemaining(300, 'create sales order')).toThrow(
            expect.objectContaining({ name: 'ECOM_GOVERNANCE_LOW', message: expect.stringContaining('40 left, 300 required') })
        );
    });

    test('assertRemaining is silent when enough units are left', () => {
        runtime.__setRemainingUsage(5000);
        expect(() => governance.assertRemaining(300, 'x')).not.toThrow();
    });
});

describe('lib/logger', () => {
    const loggerLib = loadModule('lib/logger');

    test('prefixes the scope and masks email addresses in details', () => {
        loggerLib.create('unit').audit('Customer', { email: 'jane.doe@example.com' });
        expect(log.audit).toHaveBeenCalledWith({ title: '[unit] Customer', details: '{"email":"j***@example.com"}' });
    });

    test('truncates details to the 3,999-character execution log limit', () => {
        const details = loggerLib.formatDetails('x'.repeat(5000));
        expect(details).toHaveLength(3999);
        expect(details.endsWith('...')).toBe(true);
    });

    test('formats errors as "name: message"', () => {
        const err = new Error('boom');
        err.name = 'SSS_REQUEST_TIME_EXCEEDED';
        expect(loggerLib.formatDetails(err)).toBe('SSS_REQUEST_TIME_EXCEEDED: boom');
    });
});

describe('lib/signed_http', () => {
    const signedHttp = loadModule('lib/signed_http');
    const SECRET = 'test-secret-value';

    beforeEach(() => crypto.__setSecret('custsecret_test', SECRET));

    test('signs "<timestamp>.<body>" with HMAC-SHA256 and sends lowercase hex', () => {
        const nowMs = Date.UTC(2026, 2, 15, 12, 0, 0);
        const body = '{"hello":"world"}';
        const headers = signedHttp.buildHeaders({ body, secretId: 'custsecret_test', idempotencyKey: 'k-1', nowMs });

        const expected = nodeCrypto.createHmac('sha256', SECRET).update(`${nowMs / 1000}.${body}`).digest('hex');
        expect(headers).toEqual({
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-ERP-Timestamp': String(nowMs / 1000),
            'X-ERP-Signature': `sha256=${expected}`,
            'X-Idempotency-Key': 'k-1'
        });
        expect(crypto.createSecretKey).toHaveBeenCalledWith({ secret: 'custsecret_test', encoding: 'UTF_8' });
    });

    test('postSigned posts the exact body that was signed', () => {
        https.post.mockReturnValueOnce({ code: 202, body: 'accepted' });
        const result = signedHttp.postSigned({
            url: 'https://callback.example.com/fulfillment',
            payload: { a: 1 },
            secretId: 'custsecret_test',
            idempotencyKey: 'k-2'
        });
        expect(result).toEqual({ code: 202, body: 'accepted' });

        const call = https.post.mock.calls[0][0];
        expect(call.url).toBe('https://callback.example.com/fulfillment');
        expect(call.body).toBe('{"a":1}');
        const ts = call.headers['X-ERP-Timestamp'];
        const expected = nodeCrypto.createHmac('sha256', SECRET).update(`${ts}.${call.body}`).digest('hex');
        expect(call.headers['X-ERP-Signature']).toBe(`sha256=${expected}`);
    });

    test('an unknown API secret fails before any request is sent', () => {
        expect(() =>
            signedHttp.postSigned({ url: 'https://x.example.com', payload: {}, secretId: 'custsecret_missing', idempotencyKey: 'k' })
        ).toThrow(expect.objectContaining({ name: 'INVALID_SECRET_KEY' }));
        expect(https.post).not.toHaveBeenCalled();
    });
});

describe('lib/outbox', () => {
    const outbox = loadModule('lib/outbox');
    const record = require('N/record');

    test('backoff doubles per attempt and is capped at 6 hours', () => {
        expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(outbox.backoffMinutes)).toEqual([5, 10, 20, 40, 80, 160, 320, 360, 360]);
    });

    test('enqueue writes a PENDING row keyed by the event key', () => {
        const nowMs = Date.UTC(2026, 2, 15, 12, 0, 0);
        const id = outbox.enqueue({ eventType: 'order.fulfilled', eventKey: 'order.fulfilled:IF-9', payload: { a: 1 }, nowMs });
        const row = record.__saved()[0];
        expect(id).toBe(row.id);
        expect(row.type).toBe('customrecord_ecom_outbox');
        expect(row.values).toEqual({
            name: 'order.fulfilled:IF-9',
            externalid: 'order.fulfilled:IF-9',
            custrecord_ecob_event_type: 'order.fulfilled',
            custrecord_ecob_payload: '{"a":1}',
            custrecord_ecob_status: 'PENDING',
            custrecord_ecob_attempts: 0,
            custrecord_ecob_next_attempt_min: nowMs / 60000
        });
    });

    test('nextState marks a 2xx as SENT and clears the last error', () => {
        expect(outbox.nextState({ previousAttempts: 2, maxAttempts: 8, httpCode: 200 })).toEqual({
            custrecord_ecob_attempts: 3,
            custrecord_ecob_last_http_code: 200,
            custrecord_ecob_status: 'SENT',
            custrecord_ecob_last_error: ''
        });
    });

    test('nextState treats 4xx payload rejections as permanent (DEAD)', () => {
        const values = outbox.nextState({ previousAttempts: 0, maxAttempts: 8, httpCode: 422, errorMessage: 'HTTP 422' });
        expect(values.custrecord_ecob_status).toBe('DEAD');
        expect(values).not.toHaveProperty('custrecord_ecob_next_attempt_min');
    });
});
