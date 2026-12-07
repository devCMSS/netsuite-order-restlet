/**
 * Item Fulfillment User Event: enqueue a "order.fulfilled" notification.
 *
 * This script deliberately makes NO HTTP call. It only writes an outbox row
 * that outbox_dispatch_mr.js delivers later. Reasons:
 *  - Latency: afterSubmit runs while the warehouse user waits for the save.
 *    A slow or unreachable endpoint would make every fulfillment slow.
 *  - Failure isolation: an HTTP error here could only be logged or shown to the
 *    user; with an outbox row it is retried with backoff and stays visible.
 *  - Governance: User Events have 1,000 units and share them with every other
 *    script on the record; https.post (10 units + wall-clock time) does not
 *    belong in that budget.
 *  - Consistency: the outbox row is written only after the fulfillment is
 *    committed (afterSubmit), so a notification never describes a fulfillment
 *    that was rolled back.
 *
 * Governance: lookupFields 1 + custom record save 4 = 5 units per fulfillment.
 *
 * @NApiVersion 2.1
 * @NScriptType UserEventScript
 * @NModuleScope SameAccount
 */
define([
    'N/search',
    './lib/constants',
    './lib/mapping',
    './lib/outbox',
    './lib/logger'
], (search, constants, mapping, outbox, loggerLib) => {
    const logger = loggerLib.create('fulfillment_ue');
    const CHANNEL_FIELD = constants.FIELDS.SOURCE_CHANNEL;

    /**
     * @param {record.Record} fulfillment
     * @returns {string[]} tracking numbers from the generic package sublist
     */
    function readTrackingNumbers(fulfillment) {
        const numbers = [];
        const count = fulfillment.getLineCount({ sublistId: 'package' });
        for (let line = 0; line < count; line++) {
            const value = fulfillment.getSublistValue({ sublistId: 'package', fieldId: 'packagetrackingnumber', line });
            if (value) {
                numbers.push(String(value));
            }
        }
        return numbers;
    }

    /**
     * @param {Object} context
     * @param {string} context.type
     * @param {Object} context.UserEventType
     * @param {record.Record} context.newRecord
     */
    function afterSubmit(context) {
        if (context.type !== context.UserEventType.CREATE) {
            return;
        }
        const fulfillment = context.newRecord;
        const createdFrom = fulfillment.getValue({ fieldId: 'createdfrom' });
        if (!createdFrom) {
            return;
        }

        try {
            const source = search.lookupFields({
                type: search.Type.TRANSACTION,
                id: createdFrom,
                columns: ['type', 'externalid', CHANNEL_FIELD]
            });
            // Fulfillments can also come from transfer orders; only sales orders matter here.
            if (mapping.lookupValue(source, 'type') !== 'SalesOrd') {
                return;
            }
            const channel = mapping.lookupValue(source, CHANNEL_FIELD);
            if (!constants.SOURCES.includes(channel)) {
                return; // not an e-commerce order
            }

            const eventType = constants.OUTBOX.EVENT_ORDER_FULFILLED;
            const eventKey = `${eventType}:IF-${fulfillment.id}`;
            const payload = mapping.buildFulfillmentPayload({
                eventType,
                eventId: eventKey,
                externalId: mapping.lookupValue(source, 'externalid'),
                channel,
                salesOrderId: createdFrom,
                fulfillmentId: fulfillment.id,
                trackingNumbers: readTrackingNumbers(fulfillment),
                occurredAt: new Date().toISOString()
            });
            const outboxId = outbox.enqueue({ eventType, eventKey, payload });
            logger.audit('Fulfillment enqueued', { fulfillmentId: fulfillment.id, salesOrderId: createdFrom, outboxId });
        } catch (e) {
            // The fulfillment is already committed; failing here would only show an
            // error to the warehouse user. Log loudly instead.
            logger.error('Could not enqueue fulfillment notification', {
                fulfillmentId: fulfillment.id,
                salesOrderId: createdFrom,
                error: `${e.name}: ${e.message}`
            });
        }
    }

    return { afterSubmit };
});
