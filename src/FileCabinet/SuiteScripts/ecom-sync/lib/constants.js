/**
 * Shared identifiers for the e-commerce sync scripts.
 *
 * Every record, field and script-parameter id used by the scripts lives here so
 * the SDF objects in src/Objects and the code cannot drift apart silently.
 *
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define([], () => {
    const SOURCES = Object.freeze(['magento', 'shopify']);

    const FIELDS = Object.freeze({
        SOURCE_CHANNEL: 'custbody_source_channel'
    });

    const OUTBOX = Object.freeze({
        RECORD_TYPE: 'customrecord_ecom_outbox',
        FIELDS: Object.freeze({
            EVENT_TYPE: 'custrecord_ecob_event_type',
            PAYLOAD: 'custrecord_ecob_payload',
            STATUS: 'custrecord_ecob_status',
            ATTEMPTS: 'custrecord_ecob_attempts',
            LAST_ERROR: 'custrecord_ecob_last_error',
            NEXT_ATTEMPT_MIN: 'custrecord_ecob_next_attempt_min',
            LAST_HTTP_CODE: 'custrecord_ecob_last_http_code'
        }),
        STATUS: Object.freeze({
            PENDING: 'PENDING',
            SENT: 'SENT',
            FAILED: 'FAILED',
            DEAD: 'DEAD'
        }),
        EVENT_ORDER_FULFILLED: 'order.fulfilled',
        DEFAULT_MAX_ATTEMPTS: 8,
        BACKOFF_BASE_MINUTES: 5,
        BACKOFF_MAX_MINUTES: 360
    });

    // Script parameter ids are unique per account, so each script gets its own prefix.
    const PARAMS = Object.freeze({
        RESTLET: Object.freeze({
            CURRENCY_MAP: 'custscript_ecom_rl_currency_map',
            SUBSIDIARY: 'custscript_ecom_rl_subsidiary',
            SHIP_METHOD: 'custscript_ecom_rl_ship_method'
        }),
        DISPATCH: Object.freeze({
            CALLBACK_URL: 'custscript_ecom_od_callback_url',
            SECRET_ID: 'custscript_ecom_od_secret_id',
            MAX_ATTEMPTS: 'custscript_ecom_od_max_attempts'
        }),
        INVENTORY: Object.freeze({
            ENDPOINT_URL: 'custscript_ecom_inv_endpoint_url',
            SECRET_ID: 'custscript_ecom_inv_secret_id',
            SAVED_SEARCH: 'custscript_ecom_inv_saved_search',
            BATCH_SIZE: 'custscript_ecom_inv_batch_size'
        })
    });

    const LIMITS = Object.freeze({
        MAX_ORDER_LINES: 200,
        // Units the RESTlet must still have before it starts writing records.
        // A full order costs well under this; the guard turns a would-be
        // SSS_USAGE_LIMIT_EXCEEDED into an explicit, retryable error.
        RESTLET_MIN_UNITS_BEFORE_WRITE: 300,
        // getInputData has 10,000 units; stop paging well before that.
        INVENTORY_MIN_UNITS_PER_PAGE: 200,
        INVENTORY_PAGE_SIZE: 1000,
        INVENTORY_DEFAULT_BATCH_SIZE: 100,
        INVENTORY_MAX_BATCH_SIZE: 500,
        LOG_DETAILS_MAX: 3999
    });

    return Object.freeze({ SOURCES, FIELDS, OUTBOX, PARAMS, LIMITS });
});
