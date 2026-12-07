'use strict';

/**
 * Hand-written mock of N/error. error.create returns a real Error whose name is
 * the SuiteScript error code, mirroring SuiteScriptError's name/message shape.
 */

class SuiteScriptError extends Error {
    constructor({ name, message, notifyOff }) {
        super(message);
        this.name = name;
        this.notifyOff = Boolean(notifyOff);
        this.type = 'error.SuiteScriptError';
    }
}

const create = jest.fn((options) => new SuiteScriptError(options));

module.exports = { create, SuiteScriptError, __reset: () => {} };
