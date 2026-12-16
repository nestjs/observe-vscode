import { ApiFailure } from "./api.js";

const FRESH_MS = 5 * 60_000;
/** An answer this old is not shown while a newer one cannot be had. */
const USABLE_MS = 60 * 60_000;
const MAX_ENTRIES = 200;
const FIRST_PAUSE_MS = 60_000;
const LONGEST_PAUSE_MS = 15 * 60_000;

interface Entry {
  value: unknown;
  at: number;
}

/**
 * Answers by the request they answered, and the one place that decides
 * whether to ask. Nothing here runs on a timer: an answer is asked for when
 * someone looks at code it is about, and not again for five minutes. After a
 * failure every request waits, longer each time, so an editor left open on a
 * train does not knock once per file.
 */
export class AnswerCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private pausedUntil = 0;
  private pauseMs = 0;
  /** Bumped by `clear`, so an answer to a question from before is dropped. */
  private generation = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** The newest usable answer, however it stands with freshness. */
  peek<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    return entry && this.now() - entry.at < USABLE_MS
      ? (entry.value as T)
      : undefined;
  }

  /** Whether looking again now would ask the server. */
  isDue(key: string): boolean {
    const entry = this.entries.get(key);
    return (
      !this.inFlight.has(key) &&
      this.now() >= this.pausedUntil &&
      (!entry || this.now() - entry.at >= FRESH_MS)
    );
  }

  /** A fresh answer, or undefined when it is not the time to ask for one. */
  async get<T>(key: string, ask: () => Promise<T>): Promise<T | undefined> {
    const running = this.inFlight.get(key);
    if (running) {
      return running as Promise<T>;
    }
    if (!this.isDue(key)) {
      return this.peek<T>(key);
    }
    const generation = this.generation;
    const asking = ask()
      .then((value) => {
        if (generation === this.generation) {
          this.pauseMs = 0;
          this.store(key, value);
        }
        return value;
      })
      .catch((error: unknown) => {
        if (generation === this.generation) {
          this.pause(error);
        }
        throw error;
      })
      .finally(() => {
        if (this.inFlight.get(key) === asking) {
          this.inFlight.delete(key);
        }
      });
    this.inFlight.set(key, asking);
    return asking;
  }

  /** Forgets everything, the pause included: a new sign-in, or a refresh asked for. */
  clear(): void {
    this.generation += 1;
    this.entries.clear();
    this.inFlight.clear();
    this.pausedUntil = 0;
    this.pauseMs = 0;
  }

  private store(key: string, value: unknown): void {
    this.entries.delete(key);
    this.entries.set(key, { value, at: this.now() });
    if (this.entries.size > MAX_ENTRIES) {
      this.entries.delete(this.entries.keys().next().value!);
    }
  }

  private pause(error: unknown): void {
    // A refusal will not change by asking again; being offline may, soon.
    this.pauseMs =
      error instanceof ApiFailure && error.kind !== "unreachable"
        ? LONGEST_PAUSE_MS
        : Math.min(LONGEST_PAUSE_MS, this.pauseMs * 2 || FIRST_PAUSE_MS);
    this.pausedUntil = this.now() + this.pauseMs;
  }
}
