/**
 * Mapping between the e-commerce payloads and NetSuite structures.
 *
 * Pure functions only (no N/* dependencies) so they are cheap to unit test and
 * cost no governance units.
 *
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define([], () => {
    const trim = (value) => (typeof value === 'string' ? value.trim() : value);
    const skuKey = (sku) => String(sku).trim().toUpperCase();

    /**
     * Normalize a validated order: trim strings, lower-case the email so customer
     * matching is not defeated by casing differences between storefronts.
     *
     * @param {Object} order validated order payload
     * @returns {Object} a new, normalized order object
     */
    function normalizeOrder(order) {
        return {
            externalId: order.externalId,
            orderDate: order.orderDate,
            currency: order.currency,
            source: order.source,
            shippingCost: order.shippingCost,
            customer: {
                email: order.customer.email.trim().toLowerCase(),
                firstName: order.customer.firstName.trim(),
                lastName: order.customer.lastName.trim()
            },
            shipTo: {
                name: trim(order.shipTo.name),
                line1: trim(order.shipTo.line1),
                line2: trim(order.shipTo.line2) || '',
                city: trim(order.shipTo.city),
                state: trim(order.shipTo.state) || '',
                zip: trim(order.shipTo.zip),
                country: order.shipTo.country
            },
            items: order.items.map((item) => ({
                sku: item.sku.trim(),
                quantity: item.quantity,
                unitPrice: item.unitPrice
            }))
        };
    }

    /**
     * "SHOP-shopify-1001" -> { source: "shopify", orderId: "1001" }
     *
     * @param {string} externalId
     * @returns {{source: string, orderId: string}|null}
     */
    function parseExternalId(externalId) {
        const match = /^SHOP-([a-z]+)-(.+)$/.exec(externalId || '');
        return match ? { source: match[1], orderId: match[2] } : null;
    }

    /**
     * NetSuite date fields take a JavaScript Date. Build it from the parts so the
     * calendar day is not shifted by the server time zone (new Date("YYYY-MM-DD")
     * is parsed as UTC midnight).
     *
     * @param {string} isoDate YYYY-MM-DD
     * @returns {Date}
     */
    function toNetSuiteDate(isoDate) {
        const [year, month, day] = isoDate.split('-').map(Number);
        return new Date(year, month - 1, day);
    }

    /**
     * Distinct SKUs, compared case-insensitively (NetSuite's "is" operator is
     * case-insensitive), keeping the first spelling seen.
     *
     * @param {Array<{sku: string}>} items
     * @returns {string[]}
     */
    function uniqueSkus(items) {
        const seen = new Set();
        const result = [];
        items.forEach((item) => {
            const key = skuKey(item.sku);
            if (!seen.has(key)) {
                seen.add(key);
                result.push(item.sku.trim());
            }
        });
        return result;
    }

    /**
     * Filter expression that matches all SKUs in ONE search:
     * [['isinactive','is','F'], 'AND', [['itemid','is','A'], 'OR', ['itemid','is','B']]]
     *
     * @param {string[]} skus
     * @returns {Array}
     */
    function buildSkuFilters(skus) {
        const skuClauses = [];
        skus.forEach((sku, index) => {
            if (index > 0) {
                skuClauses.push('OR');
            }
            skuClauses.push(['itemid', 'is', sku]);
        });
        return [['isinactive', 'is', 'F'], 'AND', skuClauses];
    }

    /**
     * @param {Array<{id: string, sku: string}>} rows search rows
     * @returns {Object<string, number>} upper-cased SKU -> item internal id
     */
    function indexItemsBySku(rows) {
        const index = {};
        rows.forEach((row) => {
            const key = skuKey(row.sku);
            if (!(key in index)) {
                index[key] = Number(row.id);
            }
        });
        return index;
    }

    /**
     * Resolve order items into sales order lines.
     *
     * @param {Array<{sku: string, quantity: number, unitPrice: number}>} items
     * @param {Object<string, number>} skuIndex from indexItemsBySku
     * @returns {{lines: Array<{item: number, quantity: number, rate: number}>, missingSku: (string|null)}}
     */
    function buildOrderLines(items, skuIndex) {
        const lines = [];
        for (const item of items) {
            const itemId = skuIndex[skuKey(item.sku)];
            if (itemId === undefined) {
                return { lines: [], missingSku: item.sku };
            }
            lines.push({ item: itemId, quantity: item.quantity, rate: item.unitPrice });
        }
        return { lines, missingSku: null };
    }

    /**
     * Payload sent to the fulfillment callback (the AWS Lambda endpoint).
     *
     * @param {Object} params
     * @returns {Object}
     */
    function buildFulfillmentPayload(params) {
        const parsed = parseExternalId(params.externalId) || {};
        return {
            event: params.eventType,
            eventId: params.eventId,
            externalId: params.externalId,
            source: params.channel || parsed.source || null,
            orderId: parsed.orderId || null,
            salesOrderId: Number(params.salesOrderId),
            fulfillmentId: Number(params.fulfillmentId),
            trackingNumbers: params.trackingNumbers || [],
            occurredAt: params.occurredAt
        };
    }

    /**
     * Split an array into fixed-size chunks.
     *
     * @template T
     * @param {T[]} list
     * @param {number} size
     * @returns {T[][]}
     */
    function chunk(list, size) {
        if (!Number.isInteger(size) || size <= 0) {
            throw new Error('chunk size must be a positive integer');
        }
        const chunks = [];
        for (let i = 0; i < list.length; i += size) {
            chunks.push(list.slice(i, i + size));
        }
        return chunks;
    }

    /**
     * Read a value from search.lookupFields output. Select fields come back as
     * [{value, text}], plain fields as scalars.
     *
     * @param {Object} lookup
     * @param {string} fieldId
     * @returns {string}
     */
    function lookupValue(lookup, fieldId) {
        const raw = lookup ? lookup[fieldId] : undefined;
        if (Array.isArray(raw)) {
            return raw.length ? String(raw[0].value) : '';
        }
        return raw === undefined || raw === null ? '' : String(raw);
    }

    return {
        normalizeOrder,
        parseExternalId,
        toNetSuiteDate,
        uniqueSkus,
        buildSkuFilters,
        indexItemsBySku,
        buildOrderLines,
        buildFulfillmentPayload,
        chunk,
        lookupValue
    };
});
