export enum RequestPriority {
  HERO = 0,
  VISIBLE_ROW = 1,
  VISIBLE_CARD = 2,
  APPROACHING = 3,
  BACKGROUND = 4,
}

export interface NetworkProfile {
  saveData: boolean;
  effectiveType: string | null;
  downlink: number | null;
  constrained: boolean;
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
  downlink?: number;
}

let testNetworkProfileOverride: Partial<NetworkProfile> | null = null;

export const setNetworkProfileOverrideForTests = (
  override: Partial<NetworkProfile> | null
): void => {
  testNetworkProfileOverride = override;
};

export const getNetworkProfile = (): NetworkProfile => {
  if (testNetworkProfileOverride) {
    const saveData = Boolean(testNetworkProfileOverride.saveData);
    const effectiveType = testNetworkProfileOverride.effectiveType ?? null;
    const downlink =
      typeof testNetworkProfileOverride.downlink === 'number'
        ? testNetworkProfileOverride.downlink
        : null;
    const constrained =
      testNetworkProfileOverride.constrained ??
      (saveData ||
        effectiveType === 'slow-2g' ||
        effectiveType === '2g' ||
        effectiveType === '3g' ||
        (downlink !== null && downlink > 0 && downlink < 1.5));
    return { saveData, effectiveType, downlink, constrained };
  }

  if (typeof navigator === 'undefined') {
    return {
      saveData: false,
      effectiveType: null,
      downlink: null,
      constrained: false,
    };
  }

  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection;
  if (!conn) {
    return {
      saveData: false,
      effectiveType: null,
      downlink: null,
      constrained: false,
    };
  }

  const saveData = Boolean(conn.saveData);
  const effectiveType = typeof conn.effectiveType === 'string' ? conn.effectiveType : null;
  const downlink = typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) ? conn.downlink : null;

  const constrained =
    saveData ||
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    effectiveType === '3g' ||
    (downlink !== null && downlink > 0 && downlink < 1.5);

  return {
    saveData,
    effectiveType,
    downlink,
    constrained,
  };
};

export const isConstrainedConnection = (): boolean => getNetworkProfile().constrained;

export const getLogoQueueConcurrency = (): number => (isConstrainedConnection() ? 1 : 2);

export const getAnimeEnrichmentConcurrency = (): number => (isConstrainedConnection() ? 1 : 3);

export const getRailPreloadRootMargin = (): string =>
  isConstrainedConnection() ? '100px 0px' : '250px 0px';

export const getCardObserverRootMargin = (): string =>
  isConstrainedConnection() ? '100px' : '220px';

export const isDocumentHidden = (): boolean =>
  typeof document !== 'undefined' && document.hidden === true;

export interface PriorityTaskOptions {
  priority?: RequestPriority;
  key?: string;
}

interface QueuedEntry<T = unknown> {
  key?: string;
  priority: RequestPriority;
  seq: number;
  task: () => Promise<T>;
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

export interface PriorityQueueOptions {
  maxConcurrency: number | (() => number);
  pauseBackgroundWhenHidden?: boolean;
  /**
   * Maximum consecutive non-HERO higher-priority dispatches before yielding one slot
   * to a waiting runnable BACKGROUND task (when document is visible).
   * Prevents indefinite starvation under sustained scrolling while never delaying HERO work.
   */
  backgroundStarvationLimit?: number;
}

const DEFAULT_BACKGROUND_STARVATION_LIMIT = 8;

// Single shared visibilitychange dispatcher to prevent duplicate global listeners across queues
const visibilityWakeups = new Set<() => void>();
let attachedVisibilityDocument: Document | null = null;

const dispatchVisibilityWakeups = (): void => {
  if (isDocumentHidden()) return;
  const callbacks = Array.from(visibilityWakeups);
  visibilityWakeups.clear();
  detachSharedVisibilityListenerIfIdle();
  for (const cb of callbacks) {
    try {
      cb();
    } catch {
      // ignore individual queue wakeup errors
    }
  }
};

const detachSharedVisibilityListenerIfIdle = (): void => {
  if (visibilityWakeups.size === 0 && attachedVisibilityDocument) {
    try {
      attachedVisibilityDocument.removeEventListener('visibilitychange', dispatchVisibilityWakeups);
    } catch {
      // ignore mock document cleanup errors
    }
    attachedVisibilityDocument = null;
  }
};

const registerVisibilityWakeup = (callback: () => void): void => {
  if (typeof document === 'undefined') return;
  if (attachedVisibilityDocument && attachedVisibilityDocument !== document) {
    try {
      attachedVisibilityDocument.removeEventListener('visibilitychange', dispatchVisibilityWakeups);
    } catch {
      // ignore
    }
    attachedVisibilityDocument = null;
  }
  visibilityWakeups.add(callback);
  if (!attachedVisibilityDocument) {
    document.addEventListener('visibilitychange', dispatchVisibilityWakeups);
    attachedVisibilityDocument = document;
  }
};

const unregisterVisibilityWakeup = (callback: () => void): void => {
  visibilityWakeups.delete(callback);
  detachSharedVisibilityListenerIfIdle();
};

export const getActiveVisibilityListenerCountForTests = (): number =>
  attachedVisibilityDocument ? 1 : 0;

export class QueueDisposedError extends Error {
  constructor(message = 'PriorityTaskQueue has been disposed') {
    super(message);
    this.name = 'QueueDisposedError';
  }
}

export class PriorityTaskQueue {
  private readonly getMaxConcurrency: () => number;
  private readonly pauseBackgroundWhenHidden: boolean;
  private readonly backgroundStarvationLimit: number;
  private queue: QueuedEntry<any>[] = [];
  private activeCount = 0;
  private seqCounter = 0;
  private consecutiveHigherDispatchesWhileBgWaiting = 0;
  private isProcessing = false;
  private needsRecheck = false;
  private disposed = false;
  private readonly inFlightByKey = new Map<string, QueuedEntry<any>>();

  constructor(options: number | PriorityQueueOptions = 3) {
    if (typeof options === 'number') {
      const cap = Math.max(1, options);
      this.getMaxConcurrency = () => cap;
      this.pauseBackgroundWhenHidden = true;
      this.backgroundStarvationLimit = DEFAULT_BACKGROUND_STARVATION_LIMIT;
    } else {
      const raw = options.maxConcurrency;
      this.getMaxConcurrency =
        typeof raw === 'function' ? () => Math.max(1, raw()) : () => Math.max(1, raw);
      this.pauseBackgroundWhenHidden = options.pauseBackgroundWhenHidden ?? true;
      this.backgroundStarvationLimit = Math.max(
        1,
        options.backgroundStarvationLimit ?? DEFAULT_BACKGROUND_STARVATION_LIMIT
      );
    }
  }

  enqueue<T>(task: () => Promise<T>, options?: PriorityTaskOptions): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new QueueDisposedError());
    }

    const priority = options?.priority ?? RequestPriority.VISIBLE_CARD;
    const key = options?.key;

    if (key && this.inFlightByKey.has(key)) {
      const existing = this.inFlightByKey.get(key)!;
      if (priority < existing.priority) {
        existing.priority = priority;
        this.sortQueue();
        this.processNext();
      }
      return existing.promise as Promise<T>;
    }

    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    const entry: QueuedEntry<T> = {
      key,
      priority,
      seq: ++this.seqCounter,
      task,
      promise,
      resolve,
      reject,
    };

    if (key) {
      this.inFlightByKey.set(key, entry);
    }

    this.queue.push(entry);
    this.sortQueue();
    this.processNext();
    return promise;
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.seq - b.seq;
    });
  }

  private readonly handleVisibilityWakeup = (): void => {
    if (this.disposed) return;
    this.processNext();
  };

  promote(key: string, priority: RequestPriority): void {
    if (this.disposed) return;
    const existing = this.inFlightByKey.get(key);
    if (existing && priority < existing.priority) {
      existing.priority = priority;
      this.sortQueue();
      this.processNext();
    }
  }

  resume(): void {
    if (this.disposed) return;
    this.processNext();
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.needsRecheck = false;
    this.consecutiveHigherDispatchesWhileBgWaiting = 0;
    unregisterVisibilityWakeup(this.handleVisibilityWakeup);

    // Reject all queued (not-yet-started) tasks cleanly so callers are never left hanging
    const pendingEntries = this.queue.splice(0, this.queue.length);
    const disposedError = new QueueDisposedError();
    for (const entry of pendingEntries) {
      if (entry.key && this.inFlightByKey.get(entry.key) === entry) {
        this.inFlightByKey.delete(entry.key);
      }
      entry.reject(disposedError);
    }
  }

  getStats(): { active: number; queued: number; trackedKeys: number } {
    return {
      active: this.activeCount,
      queued: this.queue.length,
      trackedKeys: this.inFlightByKey.size,
    };
  }

  private pickNextRunnableIndex(hidden: boolean): number {
    if (this.queue.length === 0) return -1;

    if (hidden) {
      return this.queue.findIndex((entry) => entry.priority < RequestPriority.BACKGROUND);
    }

    const head = this.queue[0];
    // HERO tasks always dispatch immediately without fairness deferral
    if (head.priority === RequestPriority.HERO) {
      return 0;
    }

    if (head.priority < RequestPriority.BACKGROUND) {
      const bgIndex = this.queue.findIndex((entry) => entry.priority >= RequestPriority.BACKGROUND);
      if (bgIndex !== -1) {
        if (this.consecutiveHigherDispatchesWhileBgWaiting >= this.backgroundStarvationLimit) {
          this.consecutiveHigherDispatchesWhileBgWaiting = 0;
          return bgIndex;
        }
        this.consecutiveHigherDispatchesWhileBgWaiting++;
      } else {
        this.consecutiveHigherDispatchesWhileBgWaiting = 0;
      }
      return 0;
    }

    this.consecutiveHigherDispatchesWhileBgWaiting = 0;
    return 0;
  }

  private processNext(): void {
    if (this.disposed) {
      return;
    }
    if (this.isProcessing) {
      this.needsRecheck = true;
      return;
    }

    this.isProcessing = true;
    try {
      do {
        if (this.disposed) break;
        this.needsRecheck = false;
        const limit = this.getMaxConcurrency();
        while (!this.disposed && this.activeCount < limit && this.queue.length > 0) {
          const hidden = this.pauseBackgroundWhenHidden && isDocumentHidden();
          const nextIndex = this.pickNextRunnableIndex(hidden);

          if (nextIndex === -1) {
            if (!this.disposed) {
              registerVisibilityWakeup(this.handleVisibilityWakeup);
            }
            break;
          }

          const [entry] = this.queue.splice(nextIndex, 1);
          if (!entry) break;

          this.activeCount++;
          Promise.resolve()
            .then(() => entry.task())
            .then(
              (result) => {
                entry.resolve(result);
              },
              (error) => {
                entry.reject(error);
              }
            )
            .finally(() => {
              this.activeCount--;
              if (entry.key && this.inFlightByKey.get(entry.key) === entry) {
                this.inFlightByKey.delete(entry.key);
              }
              if (!this.disposed) {
                this.processNext();
              }
            });
        }

        if (!this.disposed && this.queue.length === 0) {
          unregisterVisibilityWakeup(this.handleVisibilityWakeup);
          this.consecutiveHigherDispatchesWhileBgWaiting = 0;
        }
      } while (this.needsRecheck && !this.disposed);
    } finally {
      this.isProcessing = false;
    }
  }
}
