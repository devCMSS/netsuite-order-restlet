/**
 * Inventory sync: pushes available quantity per SKU to the e-commerce
 * inventory endpoint in signed batches.
 *
 * getInputData  pages through the inventory search (1,000 rows per page) and
 *               groups rows into batches; stops early if governance runs low
 * map           one batch = one signed POST; a failed POST throws so the
 *               framework retries that batch (see config.retryCount)
 * summarize     totals, failed batches, yields
 *
 * The source is the saved search named in custscript_ecom_inv_saved_search
 * (must expose the "itemid" and "quantityavailable" columns) or, when the
 * parameter is empty, an equivalent search built in code.
 *
 * Governance: getInputData 10,000 units, 5 units per page fetched -> the guard
 * stops at INVENTORY_MIN_UNITS_PER_PAGE remaining. Each map: https.post 10.
 *
 * @NApiVersion 2.1
 * @NScriptType MapReduceScript
 * @NModuleScope SameAccount
 */
define([
    'N/search',
    'N/runtime',
    'N/error',
    './lib/constants',
    './lib/mapping',
    './lib/governance',
    './lib/signed_http',
    './lib/logger'
], (search, runtime, error, constants, mapping, governance, signedHttp, loggerLib) => {
    const logger = loggerLib.create('inventory_sync_mr');
    const P = constants.PARAMS.INVENTORY;
    const { LIMITS } = constants;

    function readConfig() {
        const script = runtime.getCurrentScript();
        const requested = parseInt(script.getParameter({ name: P.BATCH_SIZE }), 10);
        const batchSize = requested > 0 ? Math.min(requested, LIMITS.INVENTORY_MAX_BATCH_SIZE) : LIMITS.INVENTORY_DEFAULT_BATCH_SIZE;
        return {
            url: script.getParameter({ name: P.ENDPOINT_URL }),
            secretId: script.getParameter({ name: P.SECRET_ID }),
            savedSearchId: script.getParameter({ name: P.SAVED_SEARCH }) || '',
            batchSize
        };
    }

    function buildSearch(savedSearchId) {
        if (savedSearchId) {
            return search.load({ id: savedSearchId });
        }
        return search.create({
            type: search.Type.INVENTORY_ITEM,
            filters: [['isinactive', 'is', 'F']],
            columns: [search.createColumn({ name: 'itemid', sort: search.Sort.ASC }), 'quantityavailable']
        });
    }

    /**
     * @returns {Array<{runId: string, batchNumber: number, totalBatches: number, items: Array}>}
     */
    function getInputData() {
        const config = readConfig();
        const paged = buildSearch(config.savedSearchId).runPaged({ pageSize: LIMITS.INVENTORY_PAGE_SIZE });

        const items = [];
        let pagesRead = 0;
        for (const range of paged.pageRanges) {
            if (!governance.hasRemaining(LIMITS.INVENTORY_MIN_UNITS_PER_PAGE)) {
                logger.audit('Stopping early: governance low', {
                    pagesRead,
                    totalPages: paged.pageRanges.length,
                    remainingUnits: governance.remaining()
                });
                break;
            }
            paged.fetch({ index: range.index }).data.forEach((result) => {
                const available = Number(result.getValue({ name: 'quantityavailable' }));
                items.push({
                    sku: result.getValue({ name: 'itemid' }),
                    // Empty means "none available"; never publish negative stock.
                    available: Number.isFinite(available) && available > 0 ? available : 0
                });
            });
            pagesRead++;
        }

        const runId = new Date().toISOString();
        const chunks = mapping.chunk(items, config.batchSize);
        logger.audit('Inventory collected', { rows: items.length, pagesRead, batches: chunks.length });
        return chunks.map((batchItems, index) => ({
            runId,
            batchNumber: index + 1,
            totalBatches: chunks.length,
            items: batchItems
        }));
    }

    /**
     * @param {Object} context
     * @param {string} context.value JSON batch from getInputData
     * @param {Function} context.write
     */
    function map(context) {
        const batch = JSON.parse(context.value);
        const config = readConfig();
        if (!config.url || !config.secretId) {
            throw error.create({
                name: 'ECOM_CONFIG_MISSING',
                message: `Script parameters ${P.ENDPOINT_URL} and ${P.SECRET_ID} are required`
            });
        }
        const response = signedHttp.postSigned({
            url: config.url,
            payload: {
                source: 'netsuite',
                runId: batch.runId,
                batchNumber: batch.batchNumber,
                totalBatches: batch.totalBatches,
                items: batch.items
            },
            secretId: config.secretId,
            idempotencyKey: `inventory:${batch.runId}:${batch.batchNumber}`
        });
        if (!signedHttp.isSuccess(response.code)) {
            throw error.create({
                name: 'ECOM_INVENTORY_PUSH_FAILED',
                message: `Batch ${batch.batchNumber}/${batch.totalBatches} rejected with HTTP ${response.code}`
            });
        }
        context.write({ key: 'pushed', value: String(batch.items.length) });
    }

    /**
     * @param {Object} summary
     */
    function summarize(summary) {
        if (summary.inputSummary.error) {
            logger.error('getInputData failed', summary.inputSummary.error);
        }
        let failedBatches = 0;
        summary.mapSummary.errors.iterator().each((key, err) => {
            failedBatches++;
            logger.error(`Batch ${key} failed after retries`, err);
            return true;
        });
        let pushedItems = 0;
        let pushedBatches = 0;
        summary.output.iterator().each((key, value) => {
            pushedBatches++;
            pushedItems += Number(value);
            return true;
        });
        logger.audit('Inventory sync finished', {
            pushedBatches,
            pushedItems,
            failedBatches,
            yields: summary.yields,
            seconds: summary.seconds
        });
    }

    return {
        // Re-run a failed batch twice before reporting it; the endpoint de-duplicates
        // on X-Idempotency-Key, so a retried batch is safe.
        config: { retryCount: 2, exitOnError: false },
        getInputData,
        map,
        summarize
    };
});
