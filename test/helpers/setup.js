'use strict';

/**
 * Runs before every test (setupFilesAfterEnv in jest.config.js):
 * resets the state kept inside the N/* mocks. Call counts are cleared by
 * Jest's clearMocks option.
 */

const MOCKED_MODULES = ['N/record', 'N/search', 'N/https', 'N/crypto', 'N/encode', 'N/runtime', 'N/log', 'N/error'];

beforeEach(() => {
    MOCKED_MODULES.forEach((name) => require(name).__reset());
});
