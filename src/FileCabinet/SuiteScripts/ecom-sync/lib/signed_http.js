/**
 * Outbound HTTP with HMAC-SHA256 request signing.
 *
 * Signature scheme (the receiving Lambda must implement the same check):
 *   X-ERP-Timestamp: <unix seconds>
 *   X-ERP-Signature: sha256=<lowercase hex HMAC-SHA256 of "<timestamp>.<raw body>">
 *   X-Idempotency-Key: <stable id of the event or batch>
 *
 * The shared secret is never stored in code or in a plain script parameter.
 * It lives in an API Secret (Setup > Company > API Secrets) restricted to these
 * scripts; the script parameter only holds the secret's script id
 * (e.g. "custsecret_ecom_callback_hmac"), which N/crypto resolves at runtime.
 *
 * Governance: https.post costs 10 units.
 *
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/https', 'N/crypto', 'N/encode'], (https, crypto, encode) => {
    /**
     * @param {string} secretId script id of the API Secret
     * @param {string} message
     * @returns {string} lowercase hex digest
     */
    function hmacSha256Hex(secretId, message) {
        const key = crypto.createSecretKey({ secret: secretId, encoding: encode.Encoding.UTF_8 });
        const hmac = crypto.createHmac({ algorithm: crypto.HashAlg.SHA256, key });
        hmac.update({ input: message, inputEncoding: encode.Encoding.UTF_8 });
        return hmac.digest({ outputEncoding: encode.Encoding.HEX }).toLowerCase();
    }

    /**
     * Build the signature headers for a body.
     *
     * @param {Object} options
     * @param {string} options.body raw request body
     * @param {string} options.secretId
     * @param {string} options.idempotencyKey
     * @param {number} [options.nowMs] injectable clock
     * @returns {Object<string, string>}
     */
    function buildHeaders(options) {
        const timestamp = String(Math.floor((options.nowMs || Date.now()) / 1000));
        const signature = hmacSha256Hex(options.secretId, `${timestamp}.${options.body}`);
        return {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-ERP-Timestamp': timestamp,
            'X-ERP-Signature': `sha256=${signature}`,
            'X-Idempotency-Key': options.idempotencyKey
        };
    }

    /**
     * POST a JSON payload with signature headers.
     * Network failures and timeouts are thrown by N/https; HTTP error codes are
     * returned so the caller decides what is retryable.
     *
     * @param {Object} options
     * @param {string} options.url
     * @param {Object} options.payload
     * @param {string} options.secretId
     * @param {string} options.idempotencyKey
     * @returns {{code: number, body: string}}
     */
    function postSigned(options) {
        const body = JSON.stringify(options.payload);
        const headers = buildHeaders({
            body,
            secretId: options.secretId,
            idempotencyKey: options.idempotencyKey
        });
        const response = https.post({ url: options.url, body, headers });
        return { code: Number(response.code), body: response.body || '' };
    }

    /**
     * @param {number} code
     * @returns {boolean}
     */
    function isSuccess(code) {
        return code >= 200 && code < 300;
    }

    return { hmacSha256Hex, buildHeaders, postSigned, isSuccess };
});
