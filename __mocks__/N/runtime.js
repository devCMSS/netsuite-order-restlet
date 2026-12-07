'use strict';

/**
 * Hand-written mock of N/runtime.
 *   runtime.__setParams({ custscript_x: 'value' });
 *   runtime.__setRemainingUsage(5000);              // fixed
 *   runtime.__setRemainingUsage(() => budget--);   // computed per call
 */

const state = { params: {}, usage: 5000 };

const getCurrentScript = jest.fn(() => ({
    id: 'customscript_under_test',
    deploymentId: 'customdeploy_under_test',
    getParameter({ name }) {
        return name in state.params ? state.params[name] : null;
    },
    getRemainingUsage() {
        return typeof state.usage === 'function' ? state.usage() : state.usage;
    }
}));

const ContextType = Object.freeze({
    USER_INTERFACE: 'USERINTERFACE',
    RESTLET: 'RESTLET',
    MAP_REDUCE: 'MAPREDUCE',
    CSV_IMPORT: 'CSVIMPORT'
});

module.exports = {
    getCurrentScript,
    ContextType,
    executionContext: ContextType.RESTLET,
    __setParams: (params) => {
        state.params = { ...params };
    },
    __setRemainingUsage: (usage) => {
        state.usage = usage;
    },
    __reset: () => {
        state.params = {};
        state.usage = 5000;
    }
};
