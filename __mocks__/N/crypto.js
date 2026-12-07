'use strict';

/**
 * Hand-written mock of N/crypto backed by Node's crypto module, so HMACs
 * produced by the scripts are real and can be checked against an independent
 * computation. API Secrets are simulated with __setSecret(scriptId, value).
 */

const nodeCrypto = require('node:crypto');

const HashAlg = Object.freeze({ SHA1: 'SHA1', SHA256: 'SHA256', SHA512: 'SHA512', MD5: 'MD5' });

const state = { secrets: {} };

const createSecretKey = jest.fn(({ secret, guid, encoding }) => {
    const id = secret || guid;
    if (!(id in state.secrets)) {
        const err = new Error(`Unknown API secret: ${id}`);
        err.name = 'INVALID_SECRET_KEY';
        throw err;
    }
    return { secret: id, encoding, __value: state.secrets[id] };
});

const createHmac = jest.fn(({ algorithm, key }) => {
    const hmac = nodeCrypto.createHmac(algorithm.toLowerCase(), key.__value);
    return {
        update({ input }) {
            hmac.update(input, 'utf8');
        },
        digest({ outputEncoding }) {
            // Upper-case on purpose: the scripts normalize the case, so the
            // signature does not depend on the casing NetSuite returns.
            return outputEncoding === 'HEX' ? hmac.digest('hex').toUpperCase() : hmac.digest('base64');
        }
    };
});

module.exports = {
    HashAlg,
    createSecretKey,
    createHmac,
    __setSecret: (id, value) => {
        state.secrets[id] = value;
    },
    __reset: () => {
        state.secrets = {};
    }
};
