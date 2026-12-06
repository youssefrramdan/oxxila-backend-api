// src/utils/apiError.js

// Represents predictable, operational errors (e.g. 404, 401, 400).
// Non-operational errors (bugs, crashes) should NOT use this class.
class ApiError extends Error {
  /**
   * @param {object} [extra] optional machine-readable `code` (e.g. 'OUT_OF_STOCK') and `details`
   *   the storefront can act on; both are sent to the client.
   */
  constructor(message, statusCode, extra = {}) {
    super(message);
    if (extra.code) this.code = extra.code;
    if (extra.details) this.details = extra.details;
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    this.isOperational = true;
  }
}

export default ApiError;
