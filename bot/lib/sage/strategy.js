// lib/sage/strategy.js — SAGE's ONE strategy: SMC v4.9 (lib/sage/smc.js). This file is only a thin door to the engine so the rest of SAGE
// never depends on its inner shape. Numbers come from code, never from an AI.
'use strict';
const smc = require('./smc');

const analyze = (c15, c60, opts = {}) => smc.analyze(c15, c60, opts);
const step = (s, k, hist, now, opts = {}) => smc.step(s, k, hist, now, opts);
const checklist = (s, ctx) => smc.checklist(s, ctx);

module.exports = { analyze, step, checklist, evaluateCandle: smc.evaluateCandle, TRADE_STATES: smc.TRADE_STATES, MIN_RR: smc.MIN_RR, VERSION: smc.VERSION, ENGINE_TAG: smc.MODEL, MODEL: smc.MODEL, CHECK_NAMES: smc.CHECK_NAMES, SHORT: smc.SHORT, smc };
