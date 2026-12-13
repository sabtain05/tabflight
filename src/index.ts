import { createTabFlight } from "./flight.js";
import type { FlightContext, FlightOptions, TabFlightInstance } from "./types.js";

export { createTabFlight } from "./flight.js";
export { FlightAbortError, FlightTimeoutError } from "./errors.js";
export type {
  BroadcastChannelConstructorLike,
  BroadcastChannelLike,
  BroadcastMessageEventLike,
  FlightContext,
  FlightOptions,
  LockManagerLike,
  LockRequestOptionsLike,
  SerializedError,
  StorageLike,
  TabFlightConfig,
  TabFlightInstance
} from "./types.js";

let defaultInstance: TabFlightInstance | null = null;

function getDefaultInstance(): TabFlightInstance {
  if (!defaultInstance) {
    defaultInstance = createTabFlight();
  }
  return defaultInstance;
}

export function crossTabFlight<T>(
  key: string,
  fn: (context: FlightContext) => Promise<T> | T,
  options?: FlightOptions
): Promise<T> {
  return getDefaultInstance().run(key, fn, options);
}

export function invalidateFlight(key: string): void {
  getDefaultInstance().invalidate(key);
}

export function clearFlights(): void {
  getDefaultInstance().clear();
}
