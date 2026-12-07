/**
 * Outbox dispatcher: delivers pending customrecord_ecom_outbox rows to the
 * fulfillment callback (the AWS Lambda endpoint) as signed HTTPS POSTs.
 *
 * getInputData  pending/failed rows whose next attempt is due
 * map           one row = one signed POST; record the outcome on the row
 * summarize     counts per outcome, stage errors, yields
 *
 * Delivery is at-least-once: if the script dies between the POST and the row
 * update, the row is sent again on the next run. The receiver de-duplicates on
 * the X-Idempotency-Key header (the outbox event key).
 *
 * Governance per map invocation (1,000 available): https.post 10 +
 * custom record submitFields 2. The framework yields between invocations.
 *
 * @NApiVersion 2.1
 * @NScriptType MapReduceScript
 * @NModuleScope SameAccount
 */
define([
    'N/search',
    'N/record',
    'N/runtime',
    './lib/constants',
    './lib/outbox',
    './lib/signed_http',
    './lib/logger'
], (search, record, runtime, constants, outbox, signedHttp, loggerLib) => {
    const logger = loggerLib.create('outbox_dispatch_mr');
    const { OUTBOX } = constants;
    const F = OUTBOX.FIELDS;
    const P = constants.PARAMS.DISPATCH;

    function readConfig() {
        const script = runtime.getCurrentScript();
        const maxAttempts = parseInt(script.getParameter({ name: P.MAX_ATTEMPTS }), 10);
        return {
            url: script.getParameter({ name: P.CALLBACK_URL }),
            secretId: script.getParameter({ name: P.SECRET_ID }),
            maxAttempts: maxAttempts > 0 ? maxAttempts : OUTBOX.DEFAULT_MAX_ATTEMPTS
        };
    }

    /**
     * @returns {search.Search} due rows, oldest first
     */
    function getInputData() {
        return search.create({
            type: OUTBOX.RECORD_TYPE,
            filters: [
                ['isinactive', 'is', 'F'],
                'AND',
                [[F.STATUS, 'is', OUTBOX.STATUS.PENDING], 'OR', [F.STATUS, 'is', OUTBOX.STATUS.FAILED]],
                'AND',
                [F.NEXT_ATTEMPT_MIN, 'lessthanorequalto', outbox.toEpochMinutes()]
            ],
            columns: [
                search.createColumn({ name: 'internalid', sort: search.Sort.ASC }),
                'name',
                F.PAYLOAD,
                F.ATTEMPTS
            ]
        });
    }

    /**
     * @param {Object} context
     * @param {string} context.value JSON of the search result
     * @param {Function} context.write
     */
    function map(context) {
        const row = JSON.parse(context.value);
        const outboxId = row.id;
        const eventKey = row.values.name;
        const previousAttempts = parseInt(row.values[F.ATTEMPTS], 10) || 0;
        const config = readConfig();

        let httpCode = null;
        let errorMessage = '';
        if (!config.url || !config.secretId) {
            errorMessage = `Script parameters ${P.CALLBACK_URL} and ${P.SECRET_ID} are required`;
        } else {
            try {
                const response = signedHttp.postSigned({
                    url: config.url,
                    payload: JSON.parse(row.values[F.PAYLOAD]),
                    secretId: config.secretId,
                    idempotencyKey: eventKey
                });
                httpCode = response.code;
                if (!signedHttp.isSuccess(httpCode)) {
                    errorMessage = `HTTP ${httpCode}: ${response.body.slice(0, 500)}`;
                }
            } catch (e) {
                errorMessage = `${e.name}: ${e.message}`;
            }
        }

        const values = outbox.nextState({
            previousAttempts,
            maxAttempts: config.maxAttempts,
            httpCode,
            errorMessage
        });
        record.submitFields({ type: OUTBOX.RECORD_TYPE, id: outboxId, values });

        const status = values[F.STATUS];
        if (status !== OUTBOX.STATUS.SENT) {
            logger.audit(`Delivery ${status}`, { outboxId, eventKey, attempts: values[F.ATTEMPTS], error: errorMessage });
        }
        context.write({ key: status, value: outboxId });
    }

    /**
     * @param {Object} summary
     */
    function summarize(summary) {
        if (summary.inputSummary.error) {
            logger.error('getInputData failed', summary.inputSummary.error);
        }
        summary.mapSummary.errors.iterator().each((key, err) => {
            logger.error(`map failed for outbox row ${key}`, err);
            return true;
        });

        const counts = {};
        summary.output.iterator().each((key) => {
            counts[key] = (counts[key] || 0) + 1;
            return true;
        });
        logger.audit('Dispatch finished', {
            counts,
            yields: summary.yields,
            seconds: summary.seconds,
            usage: summary.usage
        });
    }

    return { getInputData, map, summarize };
});
