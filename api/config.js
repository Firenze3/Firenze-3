'use strict';
// GET /api/config — dice al modulo se serve il codice di accesso. Non espone altro.
module.exports = function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ accessCodeRequired: !!process.env.ACCESS_CODE }));
};
