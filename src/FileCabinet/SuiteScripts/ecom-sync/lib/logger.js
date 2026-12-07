/**
 * Logging helper.
 *
 * Wraps N/log so every entry carries a scope prefix, objects are serialized,
 * details are truncated to the 3,999-character limit of the execution log, and
 * email addresses are masked before they reach the log (execution logs are
 * readable by more roles than customer records are).
 *
 * N/log is imported explicitly instead of using the global `log` so the
 * dependency is visible and can be replaced in unit tests.
 *
 * @NApiVersion 2.1
 * @NModuleScope SameAccount
 */
define(['N/log', './constants'], (log, constants) => {
    const EMAIL_RE = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

    /**
     * "jane.doe@example.com" -> "j***@example.com"
     *
     * @param {string} text
     * @returns {string}
     */
    function maskEmails(text) {
        return String(text).replace(EMAIL_RE, '$1***@$2');
    }

    /**
     * @param {*} details
     * @returns {string}
     */
    function formatDetails(details) {
        let text;
        if (details instanceof Error) {
            text = `${details.name}: ${details.message}`;
        } else if (typeof details === 'string') {
            text = details;
        } else {
            try {
                text = JSON.stringify(details);
            } catch (e) {
                text = String(details);
            }
        }
        text = maskEmails(text === undefined ? '' : text);
        const max = constants.LIMITS.LOG_DETAILS_MAX;
        return text.length > max ? `${text.slice(0, max - 3)}...` : text;
    }

    /**
     * @param {string} scope e.g. "order_restlet"
     * @returns {{debug: Function, audit: Function, error: Function}}
     */
    function create(scope) {
        const write = (level) => (title, details) => {
            log[level]({ title: `[${scope}] ${title}`, details: formatDetails(details) });
        };
        return { debug: write('debug'), audit: write('audit'), error: write('error') };
    }

    return { create, maskEmails, formatDetails };
});
