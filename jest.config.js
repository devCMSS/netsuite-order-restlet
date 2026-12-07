'use strict';

/** @type {import('jest').Config} */
module.exports = {
    testEnvironment: 'node',
    roots: ['<rootDir>/test'],
    testMatch: ['**/*.test.js'],
    // SuiteScript N/* modules only exist inside NetSuite; map them to the
    // hand-written mocks. SuiteScript files themselves are loaded by
    // test/helpers/amd.js, which resolves their define() dependencies.
    moduleNameMapper: {
        '^N/(.*)$': '<rootDir>/__mocks__/N/$1.js'
    },
    setupFilesAfterEnv: ['<rootDir>/test/helpers/setup.js'],
    clearMocks: true,
    collectCoverageFrom: ['src/FileCabinet/SuiteScripts/**/*.js'],
    coverageReporters: ['text-summary', 'lcov']
};
