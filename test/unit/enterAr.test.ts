// Enter AR with the AR tools out of the entry bundle: the boot side
// (xrEntry.ts, sessionLifecycle.startAR) requests the session inside the
// click, and SessionManager (loaded with the XR runtime) adopts it afterwards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestArSession } from '../../src/xrEntry.ts';
import { SessionManager } from '../../src/session.ts';
import { xrRuntime } from '../../src/xrRuntimeLoader.ts';
import { startAR } from '../../src/controllers/sessionLifecycle.ts';
import type { App } from '../../src/main.ts';

/** Just enough of an XRSession for SessionManager.adopt. */
class FakeSession extends EventTarget {
  enabledFeatures = ['hit-test', 'local-floor'];
  inputSources: unknown[] = [];
  visibilityState = 'visible';
  endCalls = 0;
  ended = false;
  fireEnd(): void {
    if (this.ended) return;
    this.ended = true;
    this.dispatchEvent(new Event('end'));
  }
  async end(): Promise<void> {
    this.endCalls++;
    this.fireEnd();
  }
  async requestReferenceSpace(): Promise<object> {
    return {};
  }
  async requestHitTestSource(): Promise<{ cancel(): void }> {
    return { cancel() {} };
  }
}

const fakeRenderer = () =>
  ({
    xr: {
      setReferenceSpaceType: () => {},
      setSession: async () => {},
      getReferenceSpace: () => null,
    },
  }) as never;

function withNavigator(
  requestSession: (mode: string, init: XRSessionInit) => Promise<unknown>,
  run: () => Promise<void>,
): Promise<void> {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { xr: { requestSession } },
    configurable: true,
    writable: true,
  });
  return run().finally(() => {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc);
    else delete (globalThis as Record<string, unknown>).navigator;
  });
}

test('Enter AR: requestArSession asks for immersive-ar with hit-test required and the overlay root', async () => {
  const s = new FakeSession();
  let asked: { mode: string; init: XRSessionInit } | null = null;
  await withNavigator(
    async (mode, init) => {
      asked = { mode, init };
      return s;
    },
    async () => {
      const root = {} as HTMLElement;
      const req = await requestArSession(root);
      assert.equal(req.session, s as unknown as XRSession);
      assert.equal(req.ended, false);
      assert.equal(asked!.mode, 'immersive-ar');
      assert.deepEqual(asked!.init.requiredFeatures, ['hit-test']);
      assert.ok(
        asked!.init.optionalFeatures!.includes('anchors') &&
          asked!.init.optionalFeatures!.includes('plane-detection'),
      );
      assert.equal(asked!.init.domOverlay!.root, root);
      s.fireEnd();
      assert.equal(
        req.ended,
        true,
        'an end before adopt is recorded on the request',
      );
    },
  );
});

/** A canvas-less document for the reticle label SessionManager builds. */
function withCanvasDocument(run: () => Promise<void>): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>;
  const had = 'document' in g;
  const noop: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop),
    apply: () => noop,
    set: () => true,
  });
  if (!had)
    g.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => noop,
        style: {},
      }),
    };
  return run().finally(() => {
    if (!had) delete g.document;
  });
}

test('Enter AR: SessionManager adopts a granted session, and refuses one that ended while the runtime loaded', () =>
  withCanvasDocument(async () => {
    const s = new FakeSession();
    await withNavigator(
      async () => s,
      async () => {
        const req = await requestArSession({} as HTMLElement);
        const mgr = new SessionManager(fakeRenderer(), () => {});
        let onEnd = 0;
        await mgr.adopt(req, () => onEnd++);
        assert.equal(mgr.session, s as unknown as XRSession);
        assert.equal(mgr.features.referenceSpace, 'local-floor');
        await assert.rejects(
          mgr.adopt(req, () => {}),
          /already running/,
        );
        s.fireEnd();
        assert.equal(mgr.session, null);
        assert.equal(onEnd, 1);

        const gone = new FakeSession();
        const req2 = { session: gone as unknown as XRSession, ended: false };
        gone.fireEnd();
        req2.ended = true;
        const mgr2 = new SessionManager(fakeRenderer(), () => {});
        await assert.rejects(
          mgr2.adopt(req2, () => {}),
          /ended while it was starting/,
        );
        assert.equal(
          mgr2.session,
          null,
          'no stale session after a refused adopt',
        );
      },
    );
  }));

test('Enter AR: requestSession runs inside the click (before any await), and a refused session loads no XR runtime', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const hadDocument = 'document' in g;
  const overlay = { hidden: true };
  if (!hadDocument)
    g.document = {
      getElementById: (id: string) => (id === 'overlay' ? overlay : null),
    };
  const calls: string[] = [];
  const app = {
    xrStarting: false,
    session: null,
    preview: null,
    renderer: { setClearColor: () => calls.push('clear') },
    layers: {
      setPassthroughActive: (on: boolean) => calls.push(`passthrough ${on}`),
    },
    debug: { log: (m: string) => calls.push(`log ${m}`) },
    landing: { showStartError: (m: string) => calls.push(`error ${m}`) },
    onSessionEnd: () => calls.push('end'),
  } as unknown as App;
  try {
    await withNavigator(
      async () => {
        calls.push('requestSession');
        throw new DOMException('The user denied', 'NotAllowedError');
      },
      async () => {
        const started = startAR(app);
        // Synchronously, before startAR's first await: still inside the click.
        assert.deepEqual(calls, [
          'clear',
          'passthrough true',
          'requestSession',
        ]);
        assert.equal(app.xrStarting, true);
        assert.equal(overlay.hidden, false);
        // A second click while it is starting does nothing.
        await startAR(app);
        assert.equal(calls.filter((c) => c === 'requestSession').length, 1);
        await started;
        assert.equal(app.xrStarting, false);
        assert.ok(calls.includes('passthrough false'), 'passthrough undone');
        assert.ok(
          calls.some((c) => c.startsWith('error ') && c.includes('denied')),
          'the reason is shown on the page',
        );
        assert.equal(overlay.hidden, true);
        assert.equal(xrRuntime, null, 'the XR runtime was never loaded');
      },
    );
  } finally {
    if (!hadDocument) delete g.document;
  }
});
