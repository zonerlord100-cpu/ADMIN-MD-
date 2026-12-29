// lib/pollkeys.js — many Pollinations keys, used one after another (automatic key rotation).
// The rotation engine itself is lib/keypool.js (shared with every other AI company). With NO keys at all,
// Pollinations still works in its free, keyless mode.
'use strict';
const { createPool, loadEnvKeys, restSeconds, statusOf } = require('./keypool');

const loadKeys = (env = process.env) => loadEnvKeys(['POLLINATIONS'], env);
const pool = createPool('POLLINATIONS', loadKeys(), { emptyRunsKeyless: true });

module.exports = {
  withKey: pool.withKey, status: pool.status, count: pool.count, reset: pool.reset,
  reload: (env) => pool.reload(loadKeys(env)),
  loadKeys, restSeconds, statusOf,
};
