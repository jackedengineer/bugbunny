import { type NanoUsd, nanoUsd, usdToNano } from "./prices.ts";

/**
 * The spending limit of one run.
 *
 * Money is set aside before a call is sent and settled to its real cost when
 * the call returns. Because the amount set aside is the most the call could
 * cost, what is spent plus what is promised to calls in flight can never pass
 * the limit, however many calls run at once (ADR-0007).
 */

/** Proof that money was set aside for one call. Settled exactly once. */
export interface Reservation {
  readonly amount: NanoUsd;
}

export interface Budget {
  /** Sets `amount` aside. Returns null, and changes nothing, when less than that remains. */
  reserve(amount: NanoUsd): Reservation | null;
  /** Charges what the call really cost and releases the rest of its reservation. */
  settle(reservation: Reservation, actual: NanoUsd): void;
  /** What finished calls have cost. */
  spent(): NanoUsd;
  /** What can still be reserved. Null when there is no limit. */
  remaining(): NanoUsd | null;
  /** Null when there is no limit. */
  limit(): NanoUsd | null;
  /**
   * How far real costs have exceeded their reservations, in total. Always zero
   * while the cost bound holds; anything else means the bound was wrong.
   */
  overrun(): NanoUsd;
}

function budget(limit: NanoUsd | null): Budget {
  const open = new Set<Reservation>();
  let spent = 0;
  let held = 0;
  let overrun = 0;

  const remaining = (): NanoUsd | null =>
    limit === null ? null : nanoUsd(Math.max(0, limit - spent - held));

  return {
    reserve(amount) {
      const left = remaining();
      if (left !== null && amount > left) return null;
      const reservation: Reservation = { amount };
      open.add(reservation);
      held += amount;
      return reservation;
    },
    settle(reservation, actual) {
      // Settling twice would release the same money twice and break the limit.
      if (!open.delete(reservation)) {
        throw new Error("this reservation was already settled, or belongs to another budget");
      }
      held -= reservation.amount;
      spent += actual;
      // The books stay true even if a call beat its bound; the excess is kept
      // in view so that it is reported and not absorbed.
      if (actual > reservation.amount) overrun += actual - reservation.amount;
    },
    spent: () => nanoUsd(spent),
    remaining,
    limit: () => limit,
    overrun: () => nanoUsd(overrun),
  };
}

/** A budget that stops calls once `limitUsd` could be exceeded. */
export function createBudget(options: { limitUsd: number }): Budget {
  if (!Number.isFinite(options.limitUsd) || options.limitUsd < 0) {
    throw new RangeError(`a budget needs a limit of zero or more dollars, not ${options.limitUsd}`);
  }
  return budget(usdToNano(options.limitUsd));
}

/**
 * A budget that never stops a call. Spending is still counted. It exists so
 * that having no limit is something a caller says, not something they forget.
 */
export function unlimitedBudget(): Budget {
  return budget(null);
}
