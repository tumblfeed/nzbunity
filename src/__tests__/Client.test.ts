import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Client } from '../Client';
import {
  Downloader,
  DefaultNZBQueue,
  DefaultNZBQueueItem,
  type NZBQueue,
  type NZBQueueItem,
  type NZBResult,
  type NZBAddUrlResult,
} from '../downloader';
import { DownloaderType, type DownloaderOptions } from '../store';

/**
 * A minimal in-memory Downloader used to drive Client's refresh/completion
 * logic without hitting a real SABnzbd/NZBGet instance.
 */
class FakeDownloader extends Downloader {
  queueResult: NZBQueue = { ...DefaultNZBQueue, queue: [] };
  historyResult: NZBQueueItem[] = [];

  async call(): Promise<NZBResult> {
    return { success: true };
  }
  async getCategories(): Promise<string[]> {
    return [];
  }
  async setMaxSpeed(): Promise<NZBResult> {
    return { success: true };
  }
  async getHistory(): Promise<NZBQueueItem[]> {
    return this.historyResult;
  }
  async getQueue(): Promise<NZBQueue> {
    return this.queueResult;
  }
  async pauseQueue(): Promise<NZBResult> {
    return { success: true };
  }
  async resumeQueue(): Promise<NZBResult> {
    return { success: true };
  }
  async addUrl(): Promise<NZBAddUrlResult> {
    return { success: true };
  }
  async addFile(): Promise<NZBAddUrlResult> {
    return { success: true };
  }
  async removeId(): Promise<NZBResult> {
    return { success: true };
  }
  async removeItem(): Promise<NZBResult> {
    return { success: true };
  }
  async pauseId(): Promise<NZBResult> {
    return { success: true };
  }
  async pauseItem(): Promise<NZBResult> {
    return { success: true };
  }
  async resumeId(): Promise<NZBResult> {
    return { success: true };
  }
  async resumeItem(): Promise<NZBResult> {
    return { success: true };
  }
  async test(): Promise<NZBResult> {
    return { success: true };
  }
}

function makeItem(id: string, overrides: Partial<NZBQueueItem> = {}): NZBQueueItem {
  return { ...DefaultNZBQueueItem, id, name: `Item ${id}`, ...overrides };
}

/**
 * Build a Client instance wired directly to a FakeDownloader, bypassing the
 * async store-driven downloader resolution (and the singleton) so tests are
 * fast, isolated, and don't depend on storage.
 */
function makeClient(): { client: Client; downloader: FakeDownloader } {
  const client = new Client(false); // Don't auto-start the refresh timer
  const downloader = new FakeDownloader({
    Type: DownloaderType.SABnzbd,
    ApiUrl: 'http://localhost/api',
  } as DownloaderOptions);

  // These assignments run synchronously, before the constructor's dangling
  // getActiveDownloader() promise can resolve and touch _syncDownloader.
  client._syncDownloader = downloader;
  client._downloader = Promise.resolve(downloader);

  return { client, downloader };
}

describe('Client completion detection', () => {
  beforeEach(async () => {
    // Completion state persists in session storage, don't leak it between tests
    await browser.storage.session.clear();
  });

  it('does not fire completion listeners on the very first refresh', async () => {
    const { client, downloader } = makeClient();
    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };

    const listener = vi.fn();
    client.addCompletionListener(listener);

    await client.refresh();

    expect(listener).not.toHaveBeenCalled();
  });

  it('fires a success completion when a queued item completes', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = {
      ...DefaultNZBQueue,
      queue: [makeItem('1'), makeItem('2')],
    };
    await client.refresh(); // seed previous ids, no notification expected

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('2')] }; // '1' left the queue
    downloader.historyResult = [makeItem('1', { status: 'Completed' })];
    await client.refresh();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ id: '1', status: 'Completed' }),
      true,
    );
  });

  it('fires a failure completion when history reports a failed download', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = [makeItem('1', { status: 'Failed' })];
    await client.refresh();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ id: '1', status: 'Failed' }),
      false,
    );
  });

  it('waits for a history entry, then gives up quietly if none appears', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = []; // eg. deleted in SABnzbd, which keeps no history of it
    for (let i = 0; i < 10; i++) await client.refresh();

    expect(listener).not.toHaveBeenCalled();
    expect(client._completionState?.pending).toEqual({});
  });

  it('notifies when a missing history entry shows up later', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    await client.refresh();
    expect(listener).not.toHaveBeenCalled();

    downloader.historyResult = [makeItem('1', { status: 'Completed' })];
    await client.refresh();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('waits for post-processing to finish before notifying', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = [makeItem('1', { status: 'Extracting' })];
    for (let i = 0; i < 15; i++) await client.refresh(); // Longer than the missing limit
    expect(listener).not.toHaveBeenCalled();

    downloader.historyResult = [
      makeItem('1', { status: 'Failed', message: 'Unpacking failed' }),
    ];
    await client.refresh();
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ id: '1', message: 'Unpacking failed' }),
      false,
    );
  });

  it('does not notify for deleted items', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = [makeItem('1', { status: 'Deleted' })];
    await client.refresh();

    expect(listener).not.toHaveBeenCalled();
    expect(client._completionState?.pending).toEqual({});
  });

  it('ignores a failed queue fetch instead of treating everything as finished', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1'), makeItem('2')] };
    await client.refresh();

    // Downloader unreachable: getQueue reports an error with an empty queue
    downloader.queueResult = { ...DefaultNZBQueue, status: 'Error', queue: [] };
    await client.refresh();

    // Back again, nothing changed
    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1'), makeItem('2')] };
    await client.refresh();

    expect(listener).not.toHaveBeenCalled();
  });

  it('notifies only once when refreshes overlap', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = [makeItem('1', { status: 'Completed' })];
    await Promise.all([client.refresh(), client.refresh(), client.refresh()]);

    expect(listener).toHaveBeenCalledOnce();
  });

  it('notifies only once if a finished item briefly reappears', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = [makeItem('1', { status: 'Completed' })];
    await client.refresh();

    // A stale queue snapshot still containing the item, then gone again
    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();
    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    await client.refresh();

    expect(listener).toHaveBeenCalledOnce();
  });

  it('keeps tracking across a restart (service worker stopped)', async () => {
    const first = makeClient();
    first.client.addCompletionListener(vi.fn());
    first.downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await first.client.refresh();

    // A new instance, as when the background service worker starts again
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = [makeItem('1', { status: 'Completed' })];
    await client.refresh();

    expect(listener).toHaveBeenCalledOnce();
  });

  it('leaves tracking alone in clients without completion listeners', async () => {
    const background = makeClient();
    const listener = vi.fn();
    background.client.addCompletionListener(listener);
    background.downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await background.client.refresh();

    // eg. the popup, refreshing with its own client while the item finishes
    const popup = makeClient();
    popup.downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    popup.downloader.historyResult = [makeItem('1', { status: 'Completed' })];
    await popup.client.refresh();

    background.downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    background.downloader.historyResult = [makeItem('1', { status: 'Completed' })];
    await background.client.refresh();

    expect(listener).toHaveBeenCalledOnce();
  });

  it('starts over without notifying after switching downloaders', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    const other = new FakeDownloader({
      Type: DownloaderType.NZBGet,
      ApiUrl: 'http://other/jsonrpc',
    } as DownloaderOptions);
    other.queueResult = { ...DefaultNZBQueue, queue: [] };
    other.historyResult = [makeItem('1', { status: 'Completed' })];
    client._downloader = Promise.resolve(other);
    await client.refresh();

    expect(listener).not.toHaveBeenCalled();
  });

  it('does not fire for items still present in the queue', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    // Same item, still downloading (e.g. percentage changed)
    downloader.queueResult = {
      ...DefaultNZBQueue,
      queue: [makeItem('1', { percentage: 50 })],
    };
    await client.refresh();

    expect(listener).not.toHaveBeenCalled();
  });

  it('fires once per item when multiple items finish in the same refresh', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = {
      ...DefaultNZBQueue,
      queue: [makeItem('1'), makeItem('2'), makeItem('3')],
    };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('3')] };
    downloader.historyResult = [
      makeItem('1', { status: 'Completed' }),
      makeItem('2', { status: 'Failed' }),
    ];
    await client.refresh();

    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }), true);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ id: '2' }), false);
  });

  it('passes through a failure reason from history, when present', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = [
      makeItem('1', { status: 'Failed', message: 'Par verification failed' }),
    ];
    await client.refresh();

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ id: '1', message: 'Par verification failed' }),
      false,
    );
  });

  it('stops notifying a removed listener', async () => {
    const { client, downloader } = makeClient();
    const listener = vi.fn();
    client.addCompletionListener(listener);
    client.removeCompletionListener(listener);

    downloader.queueResult = { ...DefaultNZBQueue, queue: [makeItem('1')] };
    await client.refresh();

    downloader.queueResult = { ...DefaultNZBQueue, queue: [] };
    downloader.historyResult = [makeItem('1', { status: 'Completed' })];
    await client.refresh();

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('Client.refreshIfStale', () => {
  it('skips the refresh when one started recently', async () => {
    const { client, downloader } = makeClient();
    const getQueue = vi.spyOn(downloader, 'getQueue');

    await client.refresh();
    await client.refreshIfStale(5000);
    expect(getQueue).toHaveBeenCalledTimes(1);

    client._lastRefreshAt = Date.now() - 6000;
    await client.refreshIfStale(5000);
    expect(getQueue).toHaveBeenCalledTimes(2);
  });
});
