import {
  NZBAddOptions,
  NZBQueue,
  NZBQueueItem,
  type Downloader,
} from '~/downloader';
import { SABnzbd } from '~/downloader/SABnzbd';
import { NZBGet } from '~/downloader/NZBGet';
import {
  getOptions,
  DownloaderType,
  type DownloaderOptions,
  getActiveDownloader,
  type Watcher,
  watchActiveDownloader,
  removeWatcher,
} from '~/store';
import { simplifyCategory } from '~/utils';

import { Logger } from '~/logger';
const logger = new Logger('Client');

export const downloaders = {
  [DownloaderType.SABnzbd]: SABnzbd,
  [DownloaderType.NZBGet]: NZBGet,
};

export function createDownloader(opts?: DownloaderOptions) {
  return opts?.Type && downloaders[opts.Type]
    ? new downloaders[opts.Type](opts)
    : undefined;
}

export function findApiUrl(opts?: DownloaderOptions): Promise<string | null> {
  return downloaders[opts?.Type!]?.findApiUrl(opts!) ?? null;
}

// Completion tracking state, kept in session storage so it survives the MV3
// service worker being stopped and restarted between refreshes.
const COMPLETION_STATE_KEY = 'CompletionState';
// How many refreshes an item that left the queue can be missing from history
// before we give up on it (eg. it was deleted, which SABnzbd keeps no record of).
const MAX_MISSING_CHECKS = 10;
// How many notified ids to remember, to avoid notifying the same item twice.
const MAX_NOTIFIED_IDS = 100;

interface CompletionState {
  // Identifies the downloader the ids belong to
  downloader: string;
  // Queue item ids seen on the last refresh
  queueIds: string[];
  // Items that left the queue but have no final status yet, id => times missing from history
  pending: Record<string, number>;
  // Recently notified ids, newest last
  notified: string[];
}

export type CompletionListener = (item: NZBQueueItem, success: boolean) => void;

export class Client {
  static _instance: Client | undefined;
  static getInstance() {
    if (!this._instance) this._instance = new this();
    return this._instance;
  }

  _downloader: Promise<Downloader | undefined>;
  _syncDownloader: Downloader | undefined; // Set after the promise resolves
  _queue: NZBQueue | undefined;

  _optsWatcher: Watcher | undefined;
  _timer: NodeJS.Timeout | undefined;
  _interval: number = 0;

  _listeners: ((arg0: Client) => void)[] = [];
  _refreshing: boolean = false;
  _lastRefreshAt: number = 0; // When the last refresh started (ms)

  _completionListeners: CompletionListener[] = [];
  _completionState: CompletionState | undefined; // In-memory copy of the stored state
  _completionCheck: Promise<void> = Promise.resolve(); // Serializes completion checks

  constructor(autoStart = true) {
    // Initialize with the active downloader
    this._downloader = getActiveDownloader().then((opts) => {
      this._syncDownloader = createDownloader(opts);
      return this._syncDownloader;
    });

    // Watch for changes to the active downloader
    this._optsWatcher = watchActiveDownloader((opts) => {
      this._syncDownloader = createDownloader(opts);
      this._downloader = Promise.resolve(this._syncDownloader);
      this.refresh();
    });

    // Start the refresh interval
    if (autoStart) this.start();
  }

  // Allow for cleanup
  cleanup() {
    if (this._optsWatcher) removeWatcher(this._optsWatcher);
  }

  /**
   * Async function to wait for the downloader to be ready, for guaranteed set.
   */
  getDownloader() {
    return this._downloader;
  }

  /**
   * Downloader that will be set after the downloader promise resolves.
   * Should be next tick, but not guaranteed.
   */
  get downloader() {
    return this._syncDownloader;
  }

  /**
   * Wait for the downloader to be ready, and return self for chaining.
   */
  async ready() {
    await this._downloader;
    return this;
  }

  /**
   * Refresh the queue from the downloader.
   */
  async refresh() {
    this._refreshing = true;
    this._lastRefreshAt = Date.now();
    const downloader = await this.getDownloader();
    const queue = await downloader?.getQueue();
    this._queue = queue;
    // Run checks one at a time, so overlapping refreshes don't notify twice
    this._completionCheck = this._completionCheck
      .then(() => this.checkCompletions(downloader, queue))
      .catch((err) => logger.error('Completion check failed', err));
    await this._completionCheck;
    this.onRefresh();
    setTimeout(() => (this._refreshing = false), 500); // Actual refresh is too fast, so delay
  }

  get refreshing() {
    return this._refreshing;
  }

  /**
   * Refresh unless one started within `maxAgeMs`, eg. for a wake-up alarm that
   * may fire just after the timer (or startup) already refreshed.
   */
  async refreshIfStale(maxAgeMs: number) {
    if (Date.now() - this._lastRefreshAt < maxAgeMs) return;
    await this.refresh();
  }

  /**
   * Compare the queue against the one from the previous refresh to find items
   * that left it, then look those up in the downloader's history and notify
   * completion listeners once each has a final status (Completed or Failed).
   *
   * Only runs while there are completion listeners, so clients that don't
   * notify (eg. the popup) leave the shared tracking state alone.
   */
  async checkCompletions(downloader?: Downloader, queue?: NZBQueue) {
    if (!downloader || !this._completionListeners.length) return;

    // A failed queue fetch comes back as an empty queue; don't mistake that
    // for every item finishing at once.
    if (!queue || queue.status === 'Error') return;

    const key = `${downloader.options.Type}|${downloader.options.ApiUrl}`;
    const queueIds = queue.queue.map((item) => item.id);
    const state = await this.loadCompletionState();

    // First refresh for this downloader (or just switched downloaders): start
    // tracking, but don't notify for things that finished before we watched.
    if (state?.downloader !== key) {
      await this.saveCompletionState({ downloader: key, queueIds, pending: {}, notified: [] });
      return;
    }

    const current = new Set(queueIds);
    const pending = { ...state.pending };
    const notified = [...state.notified];

    for (const id of state.queueIds) {
      if (!current.has(id) && !(id in pending)) pending[id] = 0;
    }
    // An item back in the queue (eg. retried) is no longer finished
    for (const id of Object.keys(pending)) {
      if (current.has(id)) delete pending[id];
    }

    if (Object.keys(pending).length) {
      const history = await downloader.getHistory().catch(() => []);

      for (const id of Object.keys(pending)) {
        const item = history.find((h) => h.id === id);

        if (!item) {
          // Not in history (yet); give up after a while
          if (++pending[id] >= MAX_MISSING_CHECKS) delete pending[id];
          continue;
        }

        pending[id] = 0;

        switch (item.status) {
          case 'Completed':
          case 'Failed':
            delete pending[id];
            if (!notified.includes(id)) {
              notified.push(id);
              this.onCompletion(item, item.status === 'Completed');
            }
            break;
          case 'Deleted':
            // Removed by the user or the downloader, nothing to tell anyone
            delete pending[id];
            break;
          default:
          // Still post-processing (verifying, repairing, extracting...), check again next time
        }
      }
    }

    await this.saveCompletionState({
      downloader: key,
      queueIds,
      pending,
      notified: notified.slice(-MAX_NOTIFIED_IDS),
    });
  }

  async loadCompletionState(): Promise<CompletionState | undefined> {
    if (!this._completionState && browser.storage?.session) {
      const stored = await browser.storage.session.get(COMPLETION_STATE_KEY);
      this._completionState = stored[COMPLETION_STATE_KEY] as CompletionState | undefined;
    }
    return this._completionState;
  }

  async saveCompletionState(state: CompletionState) {
    this._completionState = state;
    // Falls back to memory only where session storage is unavailable
    await browser.storage?.session?.set({ [COMPLETION_STATE_KEY]: state });
  }

  // Refresh timer

  async start(overrideInterval?: number) {
    console.debug(`[Client] Starting refresh timer on ${globalThis.location.href}`);
    // Stop any existing interval. Note the timer only runs while this context is
    // alive; the background also schedules an alarm to wake it (see background.ts)
    this.stop();
    // Starting counts as refreshing, so a wake-up alarm doesn't refresh again
    this._lastRefreshAt = Date.now();

    if (overrideInterval) {
      // Use the override interval if provided
      this._interval = overrideInterval;
    } else {
      // Or get the refresh rate from the options
      const { RefreshRate } = await getOptions();
      this._interval = Math.max(RefreshRate * 1000, 0);
    }

    // Start with a fresh queue
    await this.refresh();

    // Start the timer (if interval is > 0)
    this._timer = setInterval(() => this.refresh(), this._interval);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
  }

  // Refresh listeners

  addRefreshListener(listener: (client: Client) => void) {
    this._listeners.push(listener);
  }

  removeRefreshListener(listener: (client: Client) => void) {
    this._listeners = this._listeners.filter((l) => l !== listener);
  }

  onRefresh() {
    this._listeners.forEach((l) => l(this));
  }

  // Completion listeners (fired when a queue item finishes downloading)

  addCompletionListener(listener: CompletionListener) {
    this._completionListeners.push(listener);
  }

  removeCompletionListener(listener: CompletionListener) {
    this._completionListeners = this._completionListeners.filter((l) => l !== listener);
  }

  onCompletion(item: NZBQueueItem, success: boolean) {
    this._completionListeners.forEach((l) => l(item, success));
  }

  // Queue properties (call refresh to update)

  get name() {
    return this._syncDownloader?.name;
  }

  get type() {
    return this._syncDownloader?.type;
  }

  get status() {
    return this._queue?.status;
  }

  get speed() {
    return this._queue?.speed;
  }

  get maxSpeed() {
    return this._queue?.maxSpeed;
  }

  get sizeRemaining() {
    return this._queue?.sizeRemaining;
  }

  get timeRemaining() {
    return this._queue?.timeRemaining;
  }

  get categories() {
    return this._queue?.categories || [];
  }

  get queue(): NZBQueueItem[] {
    // Note: this is actually the queue items
    return this._queue?.queue || [];
  }

  // Convenience helpers

  isDownloading(item?: NZBQueueItem) {
    return (item ?? this._queue)?.status.toLowerCase() === 'downloading';
  }

  isPaused(item?: NZBQueueItem) {
    return (item ?? this._queue)?.status.toLowerCase() === 'paused';
  }

  isQueued(item?: NZBQueueItem) {
    return (item ?? this._queue)?.status.toLowerCase() === 'queued';
  }

  openWebUI() {
    let url = this._syncDownloader?.options.WebUrl;

    if (!url) {
      // Fallback to the API URL
      url = this._syncDownloader?.options.ApiUrl || '';
      url = url.replace(/\/(api|jsonrpc).*$/, '');
    }

    if (!url) return;

    // MV3 service workers have no window.open
    if (browser.tabs?.create) {
      browser.tabs.create({ url });
    } else {
      globalThis.open(url, '_blank');
    }
  }

  /**
   * Given a category for a download, process it using options into
   * the final category to send to the server.
   */
  async transmogrifyCategory(category?: string | null): Promise<string | undefined> {
    const { OverrideCategory, IgnoreCategories, SimplifyCategories, DefaultCategory } =
      await getOptions();

    // If we're overriding categories, use that.
    if (OverrideCategory) {
      logger.log(`Overriding category "${category}" with "${OverrideCategory}"`);
      return OverrideCategory;
    }

    // If we're ignoring categories, send nothing.
    if (IgnoreCategories) {
      logger.log(`Ignoring category "${category}"`);
      return undefined;
    }

    // If the category is empty, use the default if set.
    if (!category && DefaultCategory) {
      logger.log(`No category, using default category "${DefaultCategory}"`);
      return DefaultCategory || undefined;
    }

    // Simplify category if set
    if (category && SimplifyCategories) {
      logger.log(`Simplifying category "${category}"`);
      category = simplifyCategory(category);
      logger.log(`    >> "${category}"`);
    }

    return category || undefined;
  }

  // Proxy methods

  async _awaitRefresh<T>(promise: Promise<T> | undefined): Promise<T | undefined> {
    // Silly little helper to refresh after a promise resolves
    const res = await promise;
    await this.refresh();
    return res;
  }

  async getHistory(options?: Record<string, unknown>) {
    // No refresh, but...
    // TODO: Watch this for completions?
    return await (await this.getDownloader())?.getHistory(options);
  }

  async setMaxSpeed(bytes: number) {
    return await this._awaitRefresh((await this.getDownloader())?.setMaxSpeed(bytes));
  }

  async pauseQueue() {
    return await this._awaitRefresh((await this.getDownloader())?.pauseQueue());
  }

  async resumeQueue() {
    return await this._awaitRefresh((await this.getDownloader())?.resumeQueue());
  }

  async addUrl(url: string, options: NZBAddOptions = {}) {
    options = {
      ...options,
      category: await this.transmogrifyCategory(options?.category),
    };

    logger.log('addUrl', url, options);

    return await this._awaitRefresh((await this.getDownloader())?.addUrl(url, options));
  }

  async addFile(filename: string, content: string, options: NZBAddOptions = {}) {
    options = {
      ...options,
      category: await this.transmogrifyCategory(options?.category),
    };

    return await this._awaitRefresh(
      (await this.getDownloader())?.addFile(filename, content, options),
    );
  }

  async removeId(id: string) {
    return await this._awaitRefresh((await this.getDownloader())?.removeId(id));
  }

  async removeItem(item: NZBQueueItem) {
    return await this._awaitRefresh((await this.getDownloader())?.removeItem(item));
  }

  async pauseId(id: string) {
    return await this._awaitRefresh((await this.getDownloader())?.pauseId(id));
  }

  async pauseItem(item: NZBQueueItem) {
    return await this._awaitRefresh((await this.getDownloader())?.pauseItem(item));
  }

  async resumeId(id: string) {
    return await this._awaitRefresh((await this.getDownloader())?.resumeId(id));
  }

  async resumeItem(item: NZBQueueItem) {
    return await this._awaitRefresh((await this.getDownloader())?.resumeItem(item));
  }

  async test() {
    return await (await this.getDownloader())?.test();
  }
}

export class ManualClient extends Client {
  constructor() {
    // Don't auto-start, we don't need queue updates on content pages
    super(false);
  }

  async start() {
    // Disable timed refresh, we don't need it on content pages
    this._interval = 0;
  }
}
