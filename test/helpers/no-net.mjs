// Preloaded in CI so that an offline test which reaches for the network fails instead.
globalThis.fetch = async () => {
  throw new Error('NETWORK USED IN AN OFFLINE TEST');
};
