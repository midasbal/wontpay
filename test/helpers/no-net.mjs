// Preloaded in CI so that an offline test which reaches for the network fails instead. This machine
// is not the network: some tests serve a constructed endpoint on 127.0.0.1.
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (new URL(url).hostname !== '127.0.0.1') throw new Error('NETWORK USED IN AN OFFLINE TEST');
  return real(url, init);
};
