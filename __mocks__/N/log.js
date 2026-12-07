'use strict';

/** Hand-written mock of N/log: every level is a jest.fn() receiving {title, details}. */

module.exports = {
    debug: jest.fn(),
    audit: jest.fn(),
    error: jest.fn(),
    emergency: jest.fn(),
    __reset: () => {}
};
