import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const swSource = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

function makeServiceWorker() {
  const listeners = {};
  const stores = new Map(); // cache name -> Map(key -> {body, headers})

  function makeCache(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      async put(key, response) {
        store.set(String(key), { body: await response.text(), headers: response.headers });
      },
      async match(key) {
        const hit = store.get(String(key));
        return hit ? new Response(hit.body, { headers: hit.headers }) : undefined;
      },
      async delete(key) { return store.delete(String(key)); },
    };
  }

  // Browsers resolve relative redirect URLs against the SW scope; Node's
  // Response.redirect requires an absolute URL, so shim it for tests.
  class TestResponse extends Response {
    static redirect(url, status) {
      return super.redirect(new URL(url, 'https://wardrobe.example.com/').href, status);
    }
  }
  const sandbox = {
    console,
    URL,
    Response: TestResponse,
    btoa,
    crypto: globalThis.crypto,
    clients: { claim: async () => {} },
    caches: {
      open: async (name) => makeCache(name),
      keys: async () => [...stores.keys()],
      delete: async (name) => stores.delete(name),
    },
  };
  sandbox.self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => {},
    crypto: globalThis.crypto,
  };
  vm.createContext(sandbox);
  vm.runInContext(swSource, sandbox);
  return { listeners, stores };
}

async function share(listeners, fields) {
  let responsePromise;
  const event = {
    request: {
      url: 'https://wardrobe.example.com/share-target',
      method: 'POST',
      formData: async () => ({
        get: (name) => (name in fields ? fields[name] : null),
      }),
    },
    respondWith(promise) { responsePromise = promise; },
  };
  listeners.fetch(event);
  return responsePromise;
}

function queuedItems(stores) {
  const store = stores.get('wardrobe-v2');
  const ids = JSON.parse(store.get('/shared-queue').body);
  return ids.map((id) => JSON.parse(store.get('/shared-data/' + id).body));
}

test('two shares queue as separate items instead of overwriting', async () => {
  const { listeners, stores } = makeServiceWorker();
  const r1 = await share(listeners, { title: 'Look 1', text: '', url: 'https://instagram.com/p/1' });
  const r2 = await share(listeners, { title: 'Look 2', text: '', url: 'https://tiktok.com/@x/video/2' });
  assert.equal(r1.status, 303);
  assert.equal(r2.status, 303);
  const items = queuedItems(stores);
  assert.equal(items.length, 2);
  assert.notEqual(items[0].id, items[1].id);
  assert.equal(items[0].url, 'https://instagram.com/p/1');
  assert.equal(items[1].url, 'https://tiktok.com/@x/video/2');
});

test('large media converts to base64 without spread overflow', async () => {
  const { listeners, stores } = makeServiceWorker();
  const size = 2 * 1024 * 1024; // 2 MB: old spread conversion throws here
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 251;
  const file = {
    type: 'image/jpeg',
    name: 'photo.jpg',
    size,
    arrayBuffer: async () => bytes.buffer,
  };
  const res = await share(listeners, { title: '', text: '', url: '', media: file });
  assert.equal(res.status, 303);
  const [item] = queuedItems(stores);
  assert.ok(item.mediaBase64.startsWith('data:image/jpeg;base64,'));
  const decoded = Buffer.from(item.mediaBase64.split(',')[1], 'base64');
  assert.equal(decoded.length, size);
  assert.equal(decoded[123456], 123456 % 251);
});

test('oversized video is queued as metadata only, share still succeeds', async () => {
  const { listeners, stores } = makeServiceWorker();
  const file = {
    type: 'video/mp4',
    name: 'reel.mp4',
    size: 40 * 1024 * 1024,
    arrayBuffer: async () => { throw new Error('should not be read'); },
  };
  const res = await share(listeners, { title: 'Reel', text: '', url: 'https://instagram.com/reel/9', media: file });
  assert.equal(res.status, 303);
  const [item] = queuedItems(stores);
  assert.equal(item.mediaTooLarge, true);
  assert.equal(item.mediaBase64, undefined);
  assert.equal(item.url, 'https://instagram.com/reel/9');
});

test('malformed share redirects to the app with shared=error', async () => {
  const { listeners } = makeServiceWorker();
  let responsePromise;
  listeners.fetch({
    request: {
      url: 'https://wardrobe.example.com/share-target',
      method: 'POST',
      formData: async () => { throw new Error('bad multipart'); },
    },
    respondWith(promise) { responsePromise = promise; },
  });
  const res = await responsePromise;
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location'), /shared=error/);
});
