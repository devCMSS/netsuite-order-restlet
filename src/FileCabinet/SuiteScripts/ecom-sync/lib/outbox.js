/**
 * Transactional outbox for outbound notifications.
 *
 * Producers (the fulfillment User Event) only write a customrecord_ecom_outbox
 * row. The dispatcher Map/Reduce reads pending rows, delivers them and records
 * the outcome. This module holds the row format and the retry policy.
 *
 * "Next attempt" is stored as epoch MINUTES in an integer field: it filters
 * with a plain numeric comparison, has no time-zone or date-format ambiguity,
 * and minute resolution is enough for a backoff measured in minutes.
 *
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/record', './constants'], (record, constants) => {
    const { OUTBOX } = constants;
    const F = OUTBOX.FIELDS;

    /** HTTP codes that will not succeed on retry: the payload itself was rejected. */
    const PERMANENT_HTTP_CODES = [400, 404, 410, 422];

    /**
     * @param {number} [nowMs]
     * @returns {number}
     */
    function toEpochMinutes(nowMs) {
        return Math.floor((nowMs === undefined ? Date.now() : nowMs) / 60000);
    }

    /**
     * Exponential backoff: base * 2^(attempts-1), capped.
     * attempts=1 -> 5 min, 2 -> 10, 3 -> 20 ... capped at 360 (6 h).
     *
     * @param {number} attempts attempts made so far (>= 1)
     * @returns {number} minutes to wait before the next attempt
     */
    function backoffMinutes(attempts) {
        const exponent = Math.max(0, attempts - 1);
        return Math.min(OUTBOX.BACKOFF_BASE_MINUTES * Math.pow(2, exponent), OUTBOX.BACKOFF_MAX_MINUTES);
    }

    /**
     * Create a PENDING outbox row. The event key is stored as the row's
     * externalid, which NetSuite keeps unique per record type, so the same
     * event cannot be enqueued twice.
     *
     * @param {Object} options
     * @param {string} options.eventType
     * @param {string} options.eventKey stable, unique key, e.g. "order.fulfilled:IF-123"
     * @param {Object} options.payload
     * @param {number} [options.nowMs]
     * @returns {number} internal id of the outbox row
     */
    function enqueue(options) {
        const row = record.create({ type: OUTBOX.RECORD_TYPE });
        row.setValue({ fieldId: 'name', value: options.eventKey });
        row.setValue({ fieldId: 'externalid', value: options.eventKey });
        row.setValue({ fieldId: F.EVENT_TYPE, value: options.eventType });
        row.setValue({ fieldId: F.PAYLOAD, value: JSON.stringify(options.payload) });
        row.setValue({ fieldId: F.STATUS, value: OUTBOX.STATUS.PENDING });
        row.setValue({ fieldId: F.ATTEMPTS, value: 0 });
        row.setValue({ fieldId: F.NEXT_ATTEMPT_MIN, value: toEpochMinutes(options.nowMs) });
        return row.save();
    }

    /**
     * Decide the row update after a delivery attempt.
     *
     * @param {Object} outcome
     * @param {number} outcome.previousAttempts attempts before this one
     * @param {number} outcome.maxAttempts
     * @param {number|null} outcome.httpCode null when the request threw
     * @param {string} [outcome.errorMessage]
     * @param {number} [outcome.nowMs]
     * @returns {Object<string, *>} values for record.submitFields
     */
    function nextState(outcome) {
        const attempts = outcome.previousAttempts + 1;
        const values = {};
        values[F.ATTEMPTS] = attempts;
        values[F.LAST_HTTP_CODE] = outcome.httpCode === null ? '' : outcome.httpCode;

        if (outcome.httpCode !== null && outcome.httpCode >= 200 && outcome.httpCode < 300) {
            values[F.STATUS] = OUTBOX.STATUS.SENT;
            values[F.LAST_ERROR] = '';
            return values;
        }

        const permanent = outcome.httpCode !== null && PERMANENT_HTTP_CODES.includes(outcome.httpCode);
        values[F.LAST_ERROR] = String(outcome.errorMessage || `HTTP ${outcome.httpCode}`).slice(0, 3999);
        if (permanent || attempts >= outcome.maxAttempts) {
            values[F.STATUS] = OUTBOX.STATUS.DEAD;
        } else {
            values[F.STATUS] = OUTBOX.STATUS.FAILED;
            values[F.NEXT_ATTEMPT_MIN] = toEpochMinutes(outcome.nowMs) + backoffMinutes(attempts);
        }
        return values;
    }

    return { enqueue, nextState, backoffMinutes, toEpochMinutes, PERMANENT_HTTP_CODES };
});
