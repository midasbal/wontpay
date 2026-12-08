// For a child process that talks to a server inside the test: anything else is the network.
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (new URL(url).hostname !== '127.0.0.1') throw new Error('NETWORK USED IN AN OFFLINE TEST');
  return real(url, init);
};
