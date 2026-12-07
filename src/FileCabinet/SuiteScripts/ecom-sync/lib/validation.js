/**
 * Input validation for the order RESTlet.
 *
 * Pure functions with no N/* dependencies: every rule is unit-testable and the
 * RESTlet can reject a bad payload before spending any governance units.
 * All problems are collected so the caller gets one complete message instead
 * of fixing fields one round-trip at a time.
 *
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['./constants'], (constants) => {
    const EXTERNAL_ID_RE = /^SHOP-(magento|shopify)-[A-Za-z0-9._-]{1,64}$/;
    const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
    const CURRENCY_RE = /^[A-Z]{3}$/;
    const COUNTRY_RE = /^[A-Z]{2}$/;
    // Deliberately simple: NetSuite performs its own email validation on save.
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const STATE_REQUIRED_COUNTRIES = ['US', 'CA'];
    const NAME_MAX = 32;

    const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
    const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

    /**
     * RESTlets receive an object when the caller sends Content-Type: application/json
     * and a raw string otherwise. Accept both.
     *
     * @param {Object|string} body
     * @returns {{ok: true, value: Object}|{ok: false, message: string}}
     */
    function parseBody(body) {
        if (typeof body === 'string') {
            if (!body.trim()) {
                return { ok: false, message: 'request body is empty' };
            }
            try {
                body = JSON.parse(body);
            } catch (e) {
                return { ok: false, message: 'request body is not valid JSON' };
            }
        }
        if (!isPlainObject(body)) {
            return { ok: false, message: 'request body must be a JSON object' };
        }
        return { ok: true, value: body };
    }

    /**
     * @param {string} value
     * @returns {boolean} true for a real calendar date in YYYY-MM-DD form
     */
    function isValidIsoDate(value) {
        if (typeof value !== 'string') {
            return false;
        }
        const match = ISO_DATE_RE.exec(value);
        if (!match) {
            return false;
        }
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const date = new Date(Date.UTC(year, month - 1, day));
        return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    }

    function isValidEmail(value) {
        return typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value.trim());
    }

    function validateCustomer(customer, errors) {
        if (!isPlainObject(customer)) {
            errors.push('customer must be an object');
            return;
        }
        if (!isValidEmail(customer.email)) {
            errors.push('customer.email must be a valid email address');
        }
        ['firstName', 'lastName'].forEach((key) => {
            if (!isNonEmptyString(customer[key])) {
                errors.push(`customer.${key} is required`);
            } else if (customer[key].trim().length > NAME_MAX) {
                errors.push(`customer.${key} must be at most ${NAME_MAX} characters`);
            }
        });
    }

    function validateShipTo(shipTo, errors) {
        if (!isPlainObject(shipTo)) {
            errors.push('shipTo must be an object');
            return;
        }
        ['name', 'line1', 'city', 'zip'].forEach((key) => {
            if (!isNonEmptyString(shipTo[key])) {
                errors.push(`shipTo.${key} is required`);
            }
        });
        if (shipTo.line2 !== undefined && shipTo.line2 !== null && typeof shipTo.line2 !== 'string') {
            errors.push('shipTo.line2 must be a string when present');
        }
        if (typeof shipTo.country !== 'string' || !COUNTRY_RE.test(shipTo.country)) {
            errors.push('shipTo.country must be an ISO 3166-1 alpha-2 code (e.g. "US")');
        } else if (STATE_REQUIRED_COUNTRIES.includes(shipTo.country) && !isNonEmptyString(shipTo.state)) {
            errors.push(`shipTo.state is required for country ${shipTo.country}`);
        }
    }

    function validateItems(items, errors) {
        if (!Array.isArray(items) || items.length === 0) {
            errors.push('items must be a non-empty array');
            return;
        }
        if (items.length > constants.LIMITS.MAX_ORDER_LINES) {
            errors.push(`items must contain at most ${constants.LIMITS.MAX_ORDER_LINES} lines`);
            return;
        }
        items.forEach((item, index) => {
            const at = `items[${index}]`;
            if (!isPlainObject(item)) {
                errors.push(`${at} must be an object`);
                return;
            }
            if (!isNonEmptyString(item.sku)) {
                errors.push(`${at}.sku is required`);
            }
            if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
                errors.push(`${at}.quantity must be a positive integer`);
            }
            if (!isFiniteNumber(item.unitPrice) || item.unitPrice < 0) {
                errors.push(`${at}.unitPrice must be a number >= 0`);
            }
        });
    }

    /**
     * Validate an order payload against the RESTlet contract.
     *
     * @param {Object} order parsed request body
     * @returns {{valid: boolean, errors: string[]}}
     */
    function validateOrder(order) {
        const errors = [];
        if (!isPlainObject(order)) {
            return { valid: false, errors: ['request body must be a JSON object'] };
        }

        if (!constants.SOURCES.includes(order.source)) {
            errors.push(`source must be one of: ${constants.SOURCES.join(', ')}`);
        }

        if (typeof order.externalId !== 'string' || !EXTERNAL_ID_RE.test(order.externalId)) {
            errors.push('externalId must match SHOP-<source>-<orderId> (e.g. "SHOP-shopify-1001")');
        } else if (constants.SOURCES.includes(order.source) && !order.externalId.startsWith(`SHOP-${order.source}-`)) {
            errors.push(`externalId prefix does not match source "${order.source}"`);
        }

        if (!isValidIsoDate(order.orderDate)) {
            errors.push('orderDate must be a valid date in YYYY-MM-DD format');
        }
        if (typeof order.currency !== 'string' || !CURRENCY_RE.test(order.currency)) {
            errors.push('currency must be an ISO 4217 code (e.g. "USD")');
        }
        if (!isFiniteNumber(order.shippingCost) || order.shippingCost < 0) {
            errors.push('shippingCost must be a number >= 0');
        }

        validateCustomer(order.customer, errors);
        validateShipTo(order.shipTo, errors);
        validateItems(order.items, errors);

        return { valid: errors.length === 0, errors };
    }

    /**
     * @param {string} value
     * @returns {boolean}
     */
    function isValidExternalId(value) {
        return typeof value === 'string' && EXTERNAL_ID_RE.test(value);
    }

    return { parseBody, validateOrder, isValidIsoDate, isValidEmail, isValidExternalId };
});
