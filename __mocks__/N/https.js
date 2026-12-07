'use strict';

/**
 * Hand-written mock of N/https. Tests program responses per call, e.g.
 *   https.post.mockReturnValueOnce({ code: 200, body: '{}' });
 *   https.post.mockImplementationOnce(() => { throw timeoutError; });
 * The default response is 200 with an empty JSON body.
 */

const defaultResponse = () => ({ code: 200, body: '{}', headers: {} });

const post = jest.fn(defaultResponse);
const get = jest.fn(defaultResponse);

module.exports = {
    post,
    get,
    __reset: () => {
        post.mockReset();
        post.mockImplementation(defaultResponse);
        get.mockReset();
        get.mockImplementation(defaultResponse);
    }
};
