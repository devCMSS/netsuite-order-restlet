/**
 * E-commerce order RESTlet.
 *
 * POST  creates (or idempotently returns) a sales order for a storefront order.
 * GET   ?externalId=SHOP-<source>-<orderId> returns the sync status of an order.
 *
 * Error contract: business errors (bad payload, unknown SKU) are returned with
 * HTTP 200 and {"status":"error", ...} because they will fail again on retry.
 * Anything unexpected (platform errors, low governance, record save failures)
 * is thrown, so NetSuite answers with a non-2xx status and the caller treats it
 * as retryable. Callers must send Content-Type: application/json.
 *
 * Governance per POST (5,000 available): duplicate check 10 + SKU search 10 +
 * customer search 10 + customer save 10 (new customers only) + sales order save
 * 20 = about 60 units, plus a re-check search on a failed save. Independent of
 * the number of lines.
 *
 * @NApiVersion 2.1
 * @NScriptType Restlet
 * @NModuleScope SameAccount
 */
define([
    'N/record',
    'N/search',
    'N/runtime',
    './lib/constants',
    './lib/validation',
    './lib/mapping',
    './lib/governance',
    './lib/logger'
], (record, search, runtime, constants, validation, mapping, governance, loggerLib) => {
    const logger = loggerLib.create('order_restlet');
    const P = constants.PARAMS.RESTLET;

    const errorResponse = (code, message) => ({ status: 'error', code, message });

    /**
     * Script parameters, read once per request.
     *
     * @returns {{currencyMap: Object<string, string>, subsidiary: string, shipMethod: string}}
     */
    function readConfig() {
        const script = runtime.getCurrentScript();
        const rawMap = script.getParameter({ name: P.CURRENCY_MAP }) || '{}';
        let currencyMap;
        try {
            currencyMap = JSON.parse(rawMap);
        } catch (e) {
            // Misconfiguration, not a caller error: throw so it surfaces as non-2xx.
            throw new Error(`Script parameter ${P.CURRENCY_MAP} is not valid JSON`, { cause: e });
        }
        return {
            currencyMap,
            subsidiary: script.getParameter({ name: P.SUBSIDIARY }) || '',
            shipMethod: script.getParameter({ name: P.SHIP_METHOD }) || ''
        };
    }

    /**
     * @param {string} externalId
     * @returns {{internalId: number, tranId: string, orderStatus: string, channel: string}|null}
     */
    function findSalesOrderByExternalId(externalId) {
        const results = search
            .create({
                type: search.Type.SALES_ORDER,
                filters: [['externalidstring', 'is', externalId], 'AND', ['mainline', 'is', 'T']],
                columns: ['tranid', 'statusref', constants.FIELDS.SOURCE_CHANNEL]
            })
            .run()
            .getRange({ start: 0, end: 1 });
        if (!results.length) {
            return null;
        }
        const row = results[0];
        return {
            internalId: Number(row.id),
            tranId: row.getValue({ name: 'tranid' }),
            orderStatus: row.getValue({ name: 'statusref' }),
            channel: row.getValue({ name: constants.FIELDS.SOURCE_CHANNEL })
        };
    }

    /**
     * Resolve every SKU of the order with a single search, regardless of the
     * number of lines (one search = 10 units, versus 10 units per line).
     *
     * @param {string[]} skus distinct SKUs
     * @returns {Object<string, number>} upper-cased SKU -> item internal id
     */
    function resolveSkus(skus) {
        const rows = search
            .create({
                type: search.Type.INVENTORY_ITEM,
                filters: mapping.buildSkuFilters(skus),
                columns: ['itemid']
            })
            .run()
            .getRange({ start: 0, end: constants.LIMITS.MAX_ORDER_LINES })
            .map((result) => ({ id: result.id, sku: result.getValue({ name: 'itemid' }) }));
        return mapping.indexItemsBySku(rows);
    }

    /**
     * @param {string} email normalized (lower-case) email
     * @returns {number|null} oldest active customer with that email
     */
    function findCustomerByEmail(email) {
        const results = search
            .create({
                type: search.Type.CUSTOMER,
                filters: [['email', 'is', email], 'AND', ['isinactive', 'is', 'F']],
                columns: [search.createColumn({ name: 'internalid', sort: search.Sort.ASC })]
            })
            .run()
            .getRange({ start: 0, end: 1 });
        return results.length ? Number(results[0].id) : null;
    }

    /**
     * @param {Object} customer normalized customer
     * @param {Object} config
     * @param {string} currencyId
     * @returns {{id: number, created: boolean}}
     */
    function findOrCreateCustomer(customer, config, currencyId) {
        const existingId = findCustomerByEmail(customer.email);
        if (existingId) {
            return { id: existingId, created: false };
        }
        const rec = record.create({ type: record.Type.CUSTOMER, isDynamic: true });
        rec.setValue({ fieldId: 'isperson', value: 'T' });
        if (config.subsidiary) {
            rec.setValue({ fieldId: 'subsidiary', value: config.subsidiary });
        }
        rec.setValue({ fieldId: 'firstname', value: customer.firstName });
        rec.setValue({ fieldId: 'lastname', value: customer.lastName });
        rec.setValue({ fieldId: 'email', value: customer.email });
        rec.setValue({ fieldId: 'currency', value: currencyId });
        const id = rec.save({ enableSourcing: true, ignoreMandatoryFields: false });
        return { id: Number(id), created: true };
    }

    /**
     * Create the sales order in dynamic mode so NetSuite sources defaults
     * (terms, tax, locations) exactly as it would in the UI.
     *
     * @returns {number} sales order internal id
     */
    function createSalesOrder(order, customerId, lines, currencyId, config) {
        const parsed = mapping.parseExternalId(order.externalId);
        const so = record.create({
            type: record.Type.SALES_ORDER,
            isDynamic: true,
            defaultValues: { entity: customerId }
        });
        so.setValue({ fieldId: 'externalid', value: order.externalId });
        so.setValue({ fieldId: 'trandate', value: mapping.toNetSuiteDate(order.orderDate) });
        so.setValue({ fieldId: 'currency', value: currencyId });
        so.setValue({ fieldId: 'otherrefnum', value: parsed.orderId });
        so.setValue({ fieldId: constants.FIELDS.SOURCE_CHANNEL, value: order.source });

        lines.forEach((line) => {
            so.selectNewLine({ sublistId: 'item' });
            so.setCurrentSublistValue({ sublistId: 'item', fieldId: 'item', value: line.item });
            so.setCurrentSublistValue({ sublistId: 'item', fieldId: 'quantity', value: line.quantity });
            // Price level -1 = "Custom": keep the storefront price instead of the item's base price.
            so.setCurrentSublistValue({ sublistId: 'item', fieldId: 'price', value: -1 });
            so.setCurrentSublistValue({ sublistId: 'item', fieldId: 'rate', value: line.rate });
            so.commitLine({ sublistId: 'item' });
        });

        const address = so.getSubrecord({ fieldId: 'shippingaddress' });
        // Country first: changing it resets the address form and clears other fields.
        address.setValue({ fieldId: 'country', value: order.shipTo.country });
        address.setValue({ fieldId: 'addressee', value: order.shipTo.name });
        address.setValue({ fieldId: 'addr1', value: order.shipTo.line1 });
        address.setValue({ fieldId: 'addr2', value: order.shipTo.line2 });
        address.setValue({ fieldId: 'city', value: order.shipTo.city });
        address.setValue({ fieldId: 'state', value: order.shipTo.state });
        address.setValue({ fieldId: 'zip', value: order.shipTo.zip });

        // Ship method first: selecting it re-sources the shipping cost.
        if (config.shipMethod) {
            so.setValue({ fieldId: 'shipmethod', value: config.shipMethod });
        }
        so.setValue({ fieldId: 'shippingcost', value: order.shippingCost });

        return Number(so.save({ enableSourcing: true, ignoreMandatoryFields: false }));
    }

    function handlePost(body) {
        const parsed = validation.parseBody(body);
        if (!parsed.ok) {
            return errorResponse('VALIDATION', parsed.message);
        }
        const check = validation.validateOrder(parsed.value);
        if (!check.valid) {
            return errorResponse('VALIDATION', check.errors.join('; '));
        }
        const order = mapping.normalizeOrder(parsed.value);
        const config = readConfig();

        const currencyId = config.currencyMap[order.currency];
        if (!currencyId) {
            return errorResponse('VALIDATION', `currency ${order.currency} is not enabled for this integration`);
        }

        // Idempotency: the same storefront order always maps to the same sales order.
        const existing = findSalesOrderByExternalId(order.externalId);
        if (existing) {
            logger.audit('Duplicate order', { externalId: order.externalId, internalId: existing.internalId });
            return { status: 'duplicate', internalId: existing.internalId };
        }

        // Resolve SKUs before touching customers so a rejected order leaves no side effects.
        const skuIndex = resolveSkus(mapping.uniqueSkus(order.items));
        const { lines, missingSku } = mapping.buildOrderLines(order.items, skuIndex);
        if (missingSku) {
            logger.audit('SKU not found', { externalId: order.externalId, sku: missingSku });
            return { status: 'error', code: 'SKU_NOT_FOUND', sku: missingSku };
        }

        governance.assertRemaining(constants.LIMITS.RESTLET_MIN_UNITS_BEFORE_WRITE, 'create customer and sales order');

        const customer = findOrCreateCustomer(order.customer, config, currencyId);
        let salesOrderId;
        try {
            salesOrderId = createSalesOrder(order, customer.id, lines, currencyId, config);
        } catch (e) {
            // Two concurrent requests for the same order can both pass the duplicate
            // check; NetSuite's unique externalid rejects the second save. Re-check
            // and answer "duplicate" instead of surfacing a spurious error.
            const raced = findSalesOrderByExternalId(order.externalId);
            if (raced) {
                logger.audit('Duplicate order detected on save', { externalId: order.externalId, internalId: raced.internalId });
                return { status: 'duplicate', internalId: raced.internalId };
            }
            throw e;
        }

        logger.audit('Sales order created', {
            externalId: order.externalId,
            internalId: salesOrderId,
            customerId: customer.id,
            customerCreated: customer.created,
            lines: lines.length
        });
        return { status: 'created', internalId: salesOrderId };
    }

    /**
     * @param {Object|string} body
     * @returns {Object|string} same representation as the request
     */
    function post(body) {
        const respondAsString = typeof body === 'string';
        try {
            const response = handlePost(body);
            return respondAsString ? JSON.stringify(response) : response;
        } catch (e) {
            logger.error('POST failed', e);
            throw e;
        }
    }

    /**
     * @param {{externalId?: string}} params query string parameters
     * @returns {Object}
     */
    function get(params) {
        const externalId = params ? params.externalId : undefined;
        if (!validation.isValidExternalId(externalId)) {
            return errorResponse('VALIDATION', 'externalId query parameter is required and must match SHOP-<source>-<orderId>');
        }
        const found = findSalesOrderByExternalId(externalId);
        if (!found) {
            return { status: 'not_found', externalId };
        }
        return {
            status: 'found',
            externalId,
            internalId: found.internalId,
            tranId: found.tranId,
            orderStatus: found.orderStatus,
            channel: found.channel
        };
    }

    return { get, post };
});
