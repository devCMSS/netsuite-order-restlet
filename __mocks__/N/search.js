'use strict';

/**
 * Hand-written mock of N/search.
 *
 * Tests register a result provider per search type:
 *   search.__setResults('customer', [{ id: '7', values: { email: 'a@example.com' } }]);
 *   search.__setResults('inventoryitem', ({ filters }) => rows);   // dynamic
 * and saved searches by id with __setSavedSearch(id, rows). lookupFields answers
 * from __setLookup(type, id, values). Every created/loaded search is recorded
 * (search.create.mock.calls) so tests can count searches and inspect filters.
 */

const Type = Object.freeze({
    CUSTOMER: 'customer',
    SALES_ORDER: 'salesorder',
    INVENTORY_ITEM: 'inventoryitem',
    TRANSACTION: 'transaction',
    ITEM: 'item'
});

const Sort = Object.freeze({ ASC: 'ASC', DESC: 'DESC', NONE: 'NONE' });

const state = {
    providers: {},
    savedSearches: {},
    lookups: {},
    pageFetches: 0
};

const columnName = (column) => (typeof column === 'string' ? column : column.name);

function makeResult(type, row) {
    return {
        id: String(row.id),
        recordType: type,
        getValue(column) {
            return row.values ? row.values[columnName(column)] : undefined;
        },
        getText(column) {
            const texts = row.texts || {};
            return texts[columnName(column)];
        }
    };
}

function makeSearch(type, filters, columns, rowsResolver) {
    const resolve = () => rowsResolver({ type, filters, columns }).map((row) => makeResult(type, row));
    return {
        searchType: type,
        filters,
        columns,
        run() {
            return {
                getRange({ start, end }) {
                    return resolve().slice(start, end);
                },
                each(callback) {
                    for (const result of resolve()) {
                        if (callback(result) === false) {
                            break;
                        }
                    }
                }
            };
        },
        runPaged({ pageSize = 50 } = {}) {
            const results = resolve();
            const pageRanges = [];
            for (let i = 0; i * pageSize < results.length; i++) {
                pageRanges.push({ index: i, compoundLabel: String(i) });
            }
            return {
                count: results.length,
                pageSize,
                pageRanges,
                fetch({ index }) {
                    state.pageFetches++;
                    return { pageRange: pageRanges[index], data: results.slice(index * pageSize, (index + 1) * pageSize) };
                }
            };
        }
    };
}

function providerFor(type) {
    return (query) => {
        const provider = state.providers[type];
        if (!provider) {
            return [];
        }
        return typeof provider === 'function' ? provider(query) : provider;
    };
}

const create = jest.fn(({ type, filters = [], columns = [] }) => makeSearch(type, filters, columns, providerFor(type)));

const load = jest.fn(({ id }) => {
    const saved = state.savedSearches[id];
    if (!saved) {
        const err = new Error(`That search or mass update does not exist: ${id}`);
        err.name = 'INVALID_SEARCH';
        throw err;
    }
    return makeSearch(saved.type, [], [], () => saved.rows);
});

const lookupFields = jest.fn(({ type, id, columns }) => {
    const values = state.lookups[`${type}:${id}`] || {};
    const result = {};
    columns.forEach((column) => {
        if (column in values) {
            result[column] = values[column];
        }
    });
    return result;
});

const createColumn = jest.fn((options) => ({ ...options }));

module.exports = {
    Type,
    Sort,
    create,
    load,
    lookupFields,
    createColumn,
    __setResults: (type, rowsOrFn) => {
        state.providers[type] = rowsOrFn;
    },
    __setSavedSearch: (id, type, rows) => {
        state.savedSearches[id] = { type, rows };
    },
    __setLookup: (type, id, values) => {
        state.lookups[`${type}:${id}`] = values;
    },
    __pageFetches: () => state.pageFetches,
    __reset: () => {
        state.providers = {};
        state.savedSearches = {};
        state.lookups = {};
        state.pageFetches = 0;
    }
};
