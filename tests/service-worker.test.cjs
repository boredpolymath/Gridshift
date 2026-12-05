const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

const scope = 'https://boredpolymath.github.io/Gridshift/';
const olderScopedCache = 'gridshift:' + scope + ':v8';
const currentCache = 'gridshift:' + scope + ':v13';

function workerHarness({ failOptional = false } = {}) {
  const listeners = {};
  const entries = new Map();
  const deleted = [];
  let waitingSkipped = false;
  let claimed = false;
  const cache = {
    async put(key, value) { entries.set(String(key), value); },
    async match(key) { return entries.get(typeof key === 'string' ? key : key.url); }
  };
  const names = [olderScopedCache, currentCache, 'gridshift-shell-v8', 'another-app-cache'];
  const sandbox = {
    URL,
    Promise,
    Request: class TestRequest {
      constructor(input, options = {}) {
        this.url = new URL(input, scope).href;
        this.method = options.method || 'GET';
        this.mode = options.mode;
        this.cache = options.cache;
      }
    },
    Response: { error: () => ({ offlineError: true }) },
    fetch: async request => {
      const url = new URL(request.url);
      const optionalFailure = failOptional && url.pathname.endsWith('gridshift-mark.svg');
      return { ok: !optionalFailure, status: optionalFailure ? 404 : 200, url: request.url };
    },
    caches: {
      async open(name) {
        assert.equal(name, currentCache);
        return cache;
      },
      async match() { assert.fail('Cache lookups must use the Gridshift cache'); },
      async keys() { return names; },
      async delete(name) { deleted.push(name); return true; }
    },
    self: {
      registration: { scope },
      clients: { async claim() { claimed = true; } },
      addEventListener(name, callback) { listeners[name] = callback; },
      skipWaiting() { waitingSkipped = true; }
    }
  };
  vm.runInNewContext(source, sandbox, { filename: 'sw.js' });
  return {
    listeners, entries, deleted,
    get waitingSkipped() { return waitingSkipped; },
    get claimed() { return claimed; }
  };
}

test('service worker installs the required shell when an optional visual asset is missing', async () => {
  const harness = workerHarness({ failOptional: true });
  let installPromise;
  harness.listeners.install({ waitUntil(promise) { installPromise = promise; } });
  await installPromise;
  assert.ok(harness.entries.has('./index.html'));
  assert.ok(harness.entries.has('./core.js'));
  assert.ok(harness.entries.has('./app.js'));
  assert.equal(harness.entries.has('./assets/gridshift-mark.svg'), false);
});

test('activation removes only older Gridshift shell caches and claims clients', async () => {
  const harness = workerHarness();
  let activationPromise;
  harness.listeners.activate({ waitUntil(promise) { activationPromise = promise; } });
  await activationPromise;
  assert.deepEqual(harness.deleted, [olderScopedCache]);
  assert.equal(harness.claimed, true);
});

test('an update waits until the user chooses to activate it', () => {
  const harness = workerHarness();
  harness.listeners.message({ data: { type: 'OTHER' } });
  assert.equal(harness.waitingSkipped, false);
  harness.listeners.message({ data: { type: 'SKIP_WAITING' } });
  assert.equal(harness.waitingSkipped, true);
});

test('navigation uses the cached shell for a consistent offline app launch', async () => {
  const harness = workerHarness();
  harness.entries.set('./index.html', { shell: true });
  let responsePromise;
  harness.listeners.fetch({
    request: { method: 'GET', mode: 'navigate', url: scope },
    respondWith(promise) { responsePromise = promise; }
  });
  assert.deepEqual(await responsePromise, { shell: true });
});

test('requests to another project or origin pass through untouched', () => {
  const harness = workerHarness();
  for (const url of ['https://boredpolymath.github.io/Tripdox/app/', 'https://example.test/Gridshift/']) {
    harness.listeners.fetch({
      request: { method: 'GET', mode: 'navigate', url },
      respondWith() { assert.fail('Gridshift intercepted a foreign URL'); }
    });
  }
});
