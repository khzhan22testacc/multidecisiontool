// Wrapper for the Tesseract worker. The page's Content-Security-Policy does not
// reach inside workers, so this refuses any request to another origin before
// loading tesseract.js's own worker code. Nothing in the worker is meant to go
// anywhere: the engine and language data come from this app's own origin.
(() => {
  const here = self.location.origin;
  const same = u => new URL(typeof u === 'string' ? u : (u && u.url) || String(u), self.location.href).origin === here;
  const realFetch = self.fetch && self.fetch.bind(self);
  if (realFetch) self.fetch = (input, init) => same(input) ? realFetch(input, init) : Promise.reject(new Error('Blocked request to another origin'));
  if (self.XMLHttpRequest) {
    const open = self.XMLHttpRequest.prototype.open;
    self.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      if (!same(url)) throw new Error('Blocked request to another origin');
      return open.call(this, method, url, ...rest);
    };
  }
  const realImport = self.importScripts.bind(self);
  self.importScripts = (...urls) => {
    for (const u of urls) if (!same(u)) throw new Error('Blocked script from another origin');
    return realImport(...urls);
  };
  if (self.navigator && self.navigator.sendBeacon) self.navigator.sendBeacon = () => false;
  self.WebSocket = undefined;
})();
importScripts('../vendor/tesseract/worker.min.js');
