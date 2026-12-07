/**
 * Governance helper.
 *
 * Every server-side script runs under a usage budget (RESTlet 5,000 units;
 * Map/Reduce getInputData 10,000, each map 1,000, each reduce 5,000;
 * User Event 1,000). Running out raises SSS_USAGE_LIMIT_EXCEEDED in the middle
 * of whatever the script was doing. These helpers let a script check its budget
 * before an expensive step and stop at a point where it is safe to stop.
 *
 * Rescheduling notes:
 *  - Map/Reduce: the framework yields and resumes automatically between map and
 *    reduce invocations, so per-key work only has to fit one invocation's budget.
 *    Long loops inside getInputData are the exception; guard them with
 *    hasRemaining() and stop early (see inventory_sync_mr.js).
 *  - Scheduled scripts (not used here) would save a cursor and resubmit
 *    themselves with N/task (task.create({taskType: task.TaskType.SCHEDULED_SCRIPT}))
 *    once hasRemaining() returns false.
 *  - RESTlets cannot reschedule: the caller retries. assertRemaining() turns a
 *    low budget into an explicit, retryable error before any record is written.
 *
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/runtime', 'N/error'], (runtime, error) => {
    const GOVERNANCE_ERROR = 'ECOM_GOVERNANCE_LOW';

    /** @returns {number} units left for the current script invocation */
    function remaining() {
        return runtime.getCurrentScript().getRemainingUsage();
    }

    /**
     * @param {number} minUnits
     * @returns {boolean} true when at least minUnits are still available
     */
    function hasRemaining(minUnits) {
        return remaining() >= minUnits;
    }

    /**
     * Throw before starting work that cannot be completed within the budget.
     *
     * @param {number} minUnits
     * @param {string} step short description of the step about to run
     */
    function assertRemaining(minUnits, step) {
        const left = remaining();
        if (left < minUnits) {
            throw error.create({
                name: GOVERNANCE_ERROR,
                message: `Not enough governance units for "${step}": ${left} left, ${minUnits} required. Retry the request.`,
                notifyOff: true
            });
        }
    }

    return { remaining, hasRemaining, assertRemaining, GOVERNANCE_ERROR };
});
