'use strict';

const js = require('@eslint/js');
const globals = require('globals');
const suitescript = require('eslint-plugin-suitescript');

const SUITESCRIPT_FILES = ['src/FileCabinet/**/*.js'];

module.exports = [
    {
        ignores: ['node_modules/**', 'coverage/**']
    },
    js.configs.recommended,

    // SuiteScript 2.1: AMD modules (define), N/* module checks, JSDoc tag checks.
    ...suitescript.configs.recommended.map((config) => ({
        ...config,
        files: SUITESCRIPT_FILES,
        // The plugin preset ships browser globals and sourceType "module";
        // server-side SuiteScript is an AMD script with no DOM.
        languageOptions: {
            ecmaVersion: 2021,
            sourceType: 'script',
            globals: { define: 'readonly' }
        }
    })),
    {
        files: SUITESCRIPT_FILES,
        rules: {
            // lib/logger.js imports N/log explicitly so the dependency is visible
            // and replaceable in unit tests; the global `log` is not used anywhere.
            'suitescript/no-log-module': 'off',
            'no-restricted-globals': ['error', 'log', 'util'],
            'no-var': 'error',
            'prefer-const': 'error',
            eqeqeq: ['error', 'always'],
            'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none' }]
        }
    },

    // Tooling, tests and hand-written N/* mocks run on Node under Jest.
    {
        files: ['*.js', 'test/**/*.js', '__mocks__/**/*.js'],
        languageOptions: {
            ecmaVersion: 2023,
            sourceType: 'commonjs',
            globals: { ...globals.node, ...globals.jest }
        },
        rules: {
            'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none' }]
        }
    }
];
