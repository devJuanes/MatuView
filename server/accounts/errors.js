'use strict';

const STATUS = {
  invalid_request: 400,
  weak_password: 400,
  invalid_credentials: 401,
  unauthorized: 401,
  session_revoked: 401,
  wrong_password: 403,
  same_password: 400,
  device_not_found: 404,
  account_disabled: 403,
  email_taken: 409,
  rate_limited: 429,
  unavailable: 503,
  server: 500,
};

class AccountError extends Error {
  constructor(code) {
    super(code);
    this.name = 'AccountError';
    this.code = code;
    this.status = STATUS[code] || 500;
  }
}

module.exports = { AccountError };
