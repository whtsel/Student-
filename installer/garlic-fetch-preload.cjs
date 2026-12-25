// Preloaded by Start SUN.cmd via NODE_OPTIONS=--require=...
// Node's built-in fetch (undici) defaults headersTimeout/bodyTimeout to 300s,
// which is shorter than Garlic 9B's prompt-read time on a base PS4. Raise both
// to 30 min to match ps4-garlic's streamIdleTimeoutMs.
try {
  const { Agent, setGlobalDispatcher } = require('undici');
  setGlobalDispatcher(new Agent({
    headersTimeout: 1800000,
    bodyTimeout: 1800000,
    connectTimeout: 60000,
    keepAliveTimeout: 60000,
  }));
  console.log('[garlic-fetch] undici headersTimeout/bodyTimeout = 1800000ms');
} catch (err) {
  console.warn('[garlic-fetch] undici preload failed:', err.message);
}
