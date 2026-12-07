'use strict';

/**
 * Minimal AMD loader for SuiteScript modules under Jest.
 *
 * SuiteScript files call define([deps], factory). This loader installs a
 * temporary global `define`, requires the file (so Jest still instruments it
 * for coverage), captures deps + factory, then resolves dependencies:
 *   - "N/..." through Jest's module registry, which jest.config.js maps to
 *     the hand-written mocks in __mocks__/N
 *   - relative paths ("./lib/x") recursively through this loader
 * Each loadModule() call builds a fresh dependency graph.
 */

const path = require('node:path');

const SCRIPTS_ROOT = path.resolve(__dirname, '../../src/FileCabinet/SuiteScripts/ecom-sync');
const definitions = new Map();

function captureDefinition(file) {
    if (!definitions.has(file)) {
        let captured = null;
        global.define = (deps, factory) => {
            captured = typeof deps === 'function' ? { deps: [], factory: deps } : { deps, factory };
        };
        try {
            require(file);
        } finally {
            delete global.define;
        }
        if (!captured) {
            throw new Error(`${file} did not call define()`);
        }
        definitions.set(file, captured);
    }
    return definitions.get(file);
}

function instantiate(file, cache) {
    if (cache.has(file)) {
        return cache.get(file);
    }
    const { deps, factory } = captureDefinition(file);
    const resolved = deps.map((dep) => {
        if (dep.startsWith('N/')) {
            return require(dep);
        }
        return instantiate(withJs(path.resolve(path.dirname(file), dep)), cache);
    });
    const exported = factory(...resolved);
    cache.set(file, exported);
    return exported;
}

const withJs = (file) => (file.endsWith('.js') ? file : `${file}.js`);

/**
 * @param {string} relativePath path under src/FileCabinet/SuiteScripts/ecom-sync
 * @returns {Object} the module's exported API
 */
function loadModule(relativePath) {
    return instantiate(withJs(path.resolve(SCRIPTS_ROOT, relativePath)), new Map());
}

module.exports = { loadModule, SCRIPTS_ROOT };
