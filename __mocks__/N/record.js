'use strict';

/**
 * Hand-written mock of N/record.
 *
 * MockRecord keeps body values, committed sublist lines and subrecords in plain
 * objects so tests can assert exactly what a script wrote. Dynamic-mode rules
 * that matter to the scripts are enforced (setCurrentSublistValue requires a
 * selected line). Saved records get sequential ids starting at 1000.
 */

const Type = Object.freeze({
    CUSTOMER: 'customer',
    SALES_ORDER: 'salesorder',
    ITEM_FULFILLMENT: 'itemfulfillment',
    INVENTORY_ITEM: 'inventoryitem'
});

const state = {
    nextId: 1000,
    saved: [],
    saveHook: null
};

class MockRecord {
    constructor(options = {}) {
        this.type = options.type;
        this.isDynamic = Boolean(options.isDynamic);
        this.defaultValues = { ...(options.defaultValues || {}) };
        this.id = options.id === undefined ? null : options.id;
        this.values = { ...(options.defaultValues || {}), ...(options.values || {}) };
        this.sublists = {};
        Object.keys(options.sublists || {}).forEach((sublistId) => {
            this.sublists[sublistId] = options.sublists[sublistId].map((line) => ({ ...line }));
        });
        this.subrecords = {};
        this.currentLine = null;
        this.saveOptions = null;
    }

    setValue(options) {
        this.values[options.fieldId] = options.value;
        return this;
    }

    getValue(options) {
        const fieldId = typeof options === 'string' ? options : options.fieldId;
        return this.values[fieldId];
    }

    selectNewLine(options) {
        this.currentLine = { sublistId: options.sublistId, values: {} };
        return this;
    }

    setCurrentSublistValue(options) {
        if (!this.currentLine || this.currentLine.sublistId !== options.sublistId) {
            throw new Error(`No line selected on sublist ${options.sublistId}`);
        }
        this.currentLine.values[options.fieldId] = options.value;
        return this;
    }

    commitLine(options) {
        if (!this.currentLine || this.currentLine.sublistId !== options.sublistId) {
            throw new Error(`No line selected on sublist ${options.sublistId}`);
        }
        (this.sublists[options.sublistId] = this.sublists[options.sublistId] || []).push(this.currentLine.values);
        this.currentLine = null;
        return this;
    }

    getLineCount(options) {
        return (this.sublists[options.sublistId] || []).length;
    }

    getSublistValue(options) {
        const lines = this.sublists[options.sublistId] || [];
        return lines[options.line] ? lines[options.line][options.fieldId] : undefined;
    }

    getSubrecord(options) {
        if (!this.subrecords[options.fieldId]) {
            this.subrecords[options.fieldId] = new MockRecord({ type: 'address' });
        }
        return this.subrecords[options.fieldId];
    }

    save(options) {
        this.saveOptions = options || {};
        if (state.saveHook) {
            state.saveHook(this);
        }
        this.id = state.nextId++;
        state.saved.push(this);
        return this.id;
    }
}

const create = jest.fn((options) => new MockRecord(options));
const submitFields = jest.fn((options) => options.id);
const load = jest.fn((options) => new MockRecord(options));

module.exports = {
    Type,
    create,
    submitFields,
    load,
    MockRecord,
    /** Records saved since the last reset, in order. */
    __saved: () => state.saved,
    /** Run fn(record) before each save; throw from it to simulate a save failure. */
    __setSaveHook: (fn) => {
        state.saveHook = fn;
    },
    __reset: () => {
        state.nextId = 1000;
        state.saved = [];
        state.saveHook = null;
    }
};
