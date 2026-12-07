'use strict';

/** Hand-written mock of N/encode (only the Encoding enum is used). */

const Encoding = Object.freeze({
    UTF_8: 'UTF_8',
    BASE_16: 'BASE_16',
    BASE_64: 'BASE_64',
    BASE_64_URL_SAFE: 'BASE_64_URL_SAFE',
    HEX: 'HEX'
});

module.exports = { Encoding, __reset: () => {} };
