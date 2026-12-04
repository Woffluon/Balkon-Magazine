import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PageFlipAudioManager } from '../pageFlipAudio';

describe('PageFlipAudioManager', () => {
  // Mock localStorage for test isolation
  let mockStorage: Record<string, string> = {};

  beforeEach(() => {
    mockStorage = {};
    PageFlipAudioManager.resetInstance();

    // Setup global window and localStorage mock
    global.window = {
      localStorage: {
        getItem: (key: string) => mockStorage[key] ?? null,
        setItem: (key: string, value: string) => {
          mockStorage[key] = value;
        },
        removeItem: (key: string) => {
          delete mockStorage[key];
        },
        clear: () => {
          mockStorage = {};
        },
        key: () => null,
        length: 0,
      },
    } as unknown as Window & typeof globalThis;
  });

  afterEach(() => {
    PageFlipAudioManager.resetInstance();
    // @ts-expect-error cleanup global mock
    delete global.window;
  });

  it('provides a singleton instance matching the default export', () => {
    const instance1 = PageFlipAudioManager.getInstance();
    const instance2 = PageFlipAudioManager.getInstance();

    assert.equal(instance1, instance2);
    assert.ok(instance1 instanceof PageFlipAudioManager);
  });

  it('initializes with unmuted state by default when localStorage is empty', () => {
    const manager = PageFlipAudioManager.getInstance();
    assert.equal(manager.getMuted(), false);
  });

  it('restores muted state from localStorage on initialization', () => {
    mockStorage['balkon_reader_muted'] = 'true';
    const manager = PageFlipAudioManager.getInstance();
    assert.equal(manager.getMuted(), true);
  });

  it('toggles mute state and updates localStorage', () => {
    const manager = PageFlipAudioManager.getInstance();

    assert.equal(manager.getMuted(), false);
    const newMutedState = manager.toggleMute();
    assert.equal(newMutedState, true);
    assert.equal(manager.getMuted(), true);
    assert.equal(mockStorage['balkon_reader_muted'], 'true');

    manager.toggleMute();
    assert.equal(manager.getMuted(), false);
    assert.equal(mockStorage['balkon_reader_muted'], 'false');
  });

  it('sets muted explicitly via setMuted', () => {
    const manager = PageFlipAudioManager.getInstance();

    manager.setMuted(true);
    assert.equal(manager.getMuted(), true);
    assert.equal(mockStorage['balkon_reader_muted'], 'true');

    manager.setMuted(false);
    assert.equal(manager.getMuted(), false);
    assert.equal(mockStorage['balkon_reader_muted'], 'false');
  });

  it('notifies subscribers when mute state changes and allows unsubscribe', () => {
    const manager = PageFlipAudioManager.getInstance();
    const notifications: boolean[] = [];

    const unsubscribe = manager.subscribe((isMuted) => {
      notifications.push(isMuted);
    });

    manager.setMuted(true);
    manager.setMuted(false);
    assert.deepEqual(notifications, [true, false]);

    unsubscribe();
    manager.setMuted(true);
    // Should not receive third notification after unsubscribe
    assert.deepEqual(notifications, [true, false]);
  });

  it('does not re-notify or re-persist when setting the same mute state', () => {
    const manager = PageFlipAudioManager.getInstance();
    let callCount = 0;

    manager.subscribe(() => {
      callCount++;
    });

    manager.setMuted(false); // Already false
    assert.equal(callCount, 0);

    manager.setMuted(true); // Changed to true
    assert.equal(callCount, 1);

    manager.setMuted(true); // Still true
    assert.equal(callCount, 1);
  });

  it('calculates playback rates within the anti-machine-gun range (0.94 to 1.06)', () => {
    const manager = PageFlipAudioManager.getInstance();

    // Min boundary (random = 0)
    const minRate = manager.calculatePlaybackRate(0);
    assert.equal(minRate, 0.94);

    // Max boundary (random = 1)
    const maxRate = manager.calculatePlaybackRate(1);
    assert.equal(Math.round(maxRate * 1000) / 1000, 1.06);

    // Mid point (random = 0.5)
    const midRate = manager.calculatePlaybackRate(0.5);
    assert.equal(Math.round(midRate * 1000) / 1000, 1.00);

    // Verify 100 random variations are strictly within [0.94, 1.06]
    for (let i = 0; i < 100; i++) {
      const rate = manager.calculatePlaybackRate();
      assert.ok(rate >= 0.94 && rate <= 1.06, `Playback rate ${rate} outside expected range [0.94, 1.06]`);
    }
  });

  it('preloads /sounds/page-flip.opus directly and returns null without fallback if fetch fails', async () => {
    const manager = PageFlipAudioManager.getInstance();
    const originalFetch = global.fetch;

    try {
      let requestedUrl = '';
      global.fetch = (async (url: string | URL | Request) => {
        requestedUrl = String(url);
        return {
          ok: false,
          statusText: 'Not Found',
        } as unknown as Response;
      }) as typeof fetch;

      // Provide mock audioContext
      manager.getAudioContext = () => ({
        decodeAudioData: async () => ({}) as AudioBuffer,
      }) as unknown as AudioContext;

      const buffer = await manager.preload();
      assert.equal(buffer, null);
      assert.equal(requestedUrl, '/sounds/page-flip.opus');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('does not create AudioContext during preload() and defers decoding until play()', async () => {
    const manager = PageFlipAudioManager.getInstance();
    const originalFetch = global.fetch;
    let audioContextCreatedCount = 0;
    let decodeCallCount = 0;
    let startCallCount = 0;

    class MockAudioContext {
      state: AudioContextState = 'running';
      destination = {} as AudioDestinationNode;

      constructor() {
        audioContextCreatedCount++;
      }

      async decodeAudioData(bytes: ArrayBuffer) {
        decodeCallCount++;
        assert.equal(bytes.byteLength, 4);
        return {} as AudioBuffer;
      }

      createBufferSource() {
        return {
          buffer: null,
          playbackRate: { value: 1 },
          connect: () => {},
          start: () => {
            startCallCount++;
          },
        } as unknown as AudioBufferSourceNode;
      }

      createGain() {
        return {
          gain: { value: 1 },
          connect: () => {},
        } as unknown as GainNode;
      }

      async suspend() {
        this.state = 'suspended';
      }

      async resume() {
        this.state = 'running';
      }
    }

    (global.window as unknown as { AudioContext: typeof AudioContext }).AudioContext =
      MockAudioContext as unknown as typeof AudioContext;

    try {
      global.fetch = (async () =>
        ({
          ok: true,
          arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
        }) as unknown as Response) as typeof fetch;

      await manager.preload();
      assert.equal(audioContextCreatedCount, 0);
      assert.equal(decodeCallCount, 0);

      await manager.play();
      assert.equal(audioContextCreatedCount, 1);
      assert.equal(decodeCallCount, 1);
      assert.equal(startCallCount, 1);

      await manager.suspend();
      assert.equal(manager.getAudioContext()?.state, 'suspended');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('coalesces concurrent play() calls queued while audio is decoding into a single playback', async () => {
    const manager = PageFlipAudioManager.getInstance();
    const originalFetch = global.fetch;
    let startCallCount = 0;
    let resolveDecode!: (buf: AudioBuffer) => void;

    class MockAudioContext {
      state: AudioContextState = 'running';
      destination = {} as AudioDestinationNode;

      decodeAudioData() {
        return new Promise<AudioBuffer>((resolve) => {
          resolveDecode = resolve;
        });
      }

      createBufferSource() {
        return {
          buffer: null,
          playbackRate: { value: 1 },
          connect: () => {},
          start: () => {
            startCallCount++;
          },
        } as unknown as AudioBufferSourceNode;
      }

      createGain() {
        return {
          gain: { value: 1 },
          connect: () => {},
        } as unknown as GainNode;
      }
    }

    (global.window as unknown as { AudioContext: typeof AudioContext }).AudioContext =
      MockAudioContext as unknown as typeof AudioContext;

    try {
      global.fetch = (async () =>
        ({
          ok: true,
          arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
        }) as unknown as Response) as typeof fetch;

      const p1 = manager.play();
      const p2 = manager.play();
      const p3 = manager.play();

      await new Promise((resolve) => setTimeout(resolve, 10));
      resolveDecode({} as AudioBuffer);
      await Promise.all([p1, p2, p3]);

      assert.equal(startCallCount, 1);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
