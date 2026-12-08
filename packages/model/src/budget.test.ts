import { describe, expect, it } from "vitest";
import { type Budget, createBudget, type Reservation, unlimitedBudget } from "./budget.ts";
import { nanoToUsd, nanoUsd, usdToNano } from "./prices.ts";

const usd = (amount: number) => usdToNano(amount);

function reserved(budget: Budget, amount: number): Reservation {
  const reservation = budget.reserve(usd(amount));
  if (!reservation) throw new Error(`could not reserve $${amount}`);
  return reservation;
}

describe("a budget with a limit", () => {
  it("starts with all of it remaining and nothing spent", () => {
    const budget = createBudget({ limitUsd: 2 });

    expect(budget.limit()).toBe(usd(2));
    expect(budget.remaining()).toBe(usd(2));
    expect(budget.spent()).toBe(0);
  });

  it("sets a reservation aside, so that two calls cannot both count on the same money", () => {
    const budget = createBudget({ limitUsd: 1 });

    reserved(budget, 0.6);

    expect(budget.remaining()).toBe(usd(0.4));
    expect(budget.reserve(usd(0.6))).toBeNull();
    expect(budget.spent()).toBe(0);
  });

  it("refuses a reservation larger than what remains, and changes nothing", () => {
    const budget = createBudget({ limitUsd: 1 });
    reserved(budget, 0.25);

    expect(budget.reserve(usd(0.76))).toBeNull();

    expect(budget.remaining()).toBe(usd(0.75));
    expect(budget.spent()).toBe(0);
  });

  it("allows a reservation of exactly what remains", () => {
    const budget = createBudget({ limitUsd: 1 });

    expect(budget.reserve(usd(1))).not.toBeNull();
    expect(budget.remaining()).toBe(0);
  });

  it("charges what the call really cost and releases the rest of the reservation", () => {
    const budget = createBudget({ limitUsd: 1 });
    const reservation = reserved(budget, 0.6);

    budget.settle(reservation, usd(0.15));

    expect(budget.spent()).toBe(usd(0.15));
    expect(budget.remaining()).toBe(usd(0.85));
  });

  it("releases the whole reservation for a call that turned out to cost nothing", () => {
    const budget = createBudget({ limitUsd: 1 });

    budget.settle(reserved(budget, 0.6), nanoUsd(0));

    expect(budget.remaining()).toBe(usd(1));
  });

  it("refuses everything when the limit is zero", () => {
    const budget = createBudget({ limitUsd: 0 });

    expect(budget.reserve(nanoUsd(1))).toBeNull();
    expect(budget.reserve(nanoUsd(0))).not.toBeNull();
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    "cannot be created with a limit of %s",
    (limitUsd) => {
      expect(() => createBudget({ limitUsd })).toThrow();
    },
  );
});

describe("mistakes in using a budget", () => {
  it("throws when a reservation is settled twice, which would release its money twice", () => {
    const budget = createBudget({ limitUsd: 1 });
    const reservation = reserved(budget, 0.5);
    budget.settle(reservation, usd(0.1));

    expect(() => budget.settle(reservation, usd(0.1))).toThrow(/already settled/);
    expect(budget.spent()).toBe(usd(0.1));
  });

  it("throws when a reservation from another budget is settled", () => {
    const mine = createBudget({ limitUsd: 1 });
    const theirs = createBudget({ limitUsd: 1 });

    expect(() => mine.settle(reserved(theirs, 0.5), usd(0.1))).toThrow();
  });
});

describe("a call that cost more than was reserved", () => {
  it("is charged in full and reported, never hidden", () => {
    // The reservation is meant to be an upper bound. If one is ever beaten,
    // the books must still be true, and the excess must be visible.
    const budget = createBudget({ limitUsd: 1 });

    budget.settle(reserved(budget, 0.2), usd(0.25));

    expect(budget.spent()).toBe(usd(0.25));
    expect(budget.overrun()).toBe(usd(0.05));
    expect(budget.remaining()).toBe(usd(0.75));
  });

  it("leaves nothing to reserve once the excess has used the limit up", () => {
    const budget = createBudget({ limitUsd: 1 });

    budget.settle(reserved(budget, 1), usd(1.5));

    expect(budget.remaining()).toBe(0);
    expect(budget.reserve(nanoUsd(1))).toBeNull();
  });
});

describe("a budget with no limit", () => {
  it("never refuses, and still counts what was spent", () => {
    const budget = unlimitedBudget();

    const reservation = budget.reserve(usd(1_000_000));
    if (!reservation) throw new Error("an unlimited budget refused");
    budget.settle(reservation, usd(3.5));

    expect(budget.limit()).toBeNull();
    expect(budget.remaining()).toBeNull();
    expect(nanoToUsd(budget.spent())).toBe(3.5);
  });
});

describe("the guarantee", () => {
  /** A small repeatable generator, so a failure can be reproduced from its seed. */
  function generator(seed: number): (below: number) => number {
    let state = seed;
    return (below) => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state % below;
    };
  }

  it.each([3, 41, 2026, 90_210])(
    "holds through any order of reservations and settlements (seed %i)",
    (seed) => {
      const next = generator(seed);
      const limit = usd(1 + next(5));
      const budget = createBudget({ limitUsd: nanoToUsd(limit) });
      const inFlight: Array<{ reservation: Reservation; amount: number }> = [];
      let settled = 0;

      for (let step = 0; step < 5_000; step++) {
        // Several calls are usually in flight at once, as with finders running together.
        const settleOne = inFlight.length > 0 && (inFlight.length >= 6 || next(2) === 0);
        if (settleOne) {
          const [call] = inFlight.splice(next(inFlight.length), 1);
          if (!call) throw new Error("unreachable");
          // A call may use anything up to what was reserved for it, often all of it.
          const actual = next(3) === 0 ? call.amount : next(call.amount + 1);
          budget.settle(call.reservation, nanoUsd(actual));
          settled += actual;
        } else {
          const amount = next(Math.floor(limit / 3));
          const before = budget.remaining();
          const reservation = budget.reserve(nanoUsd(amount));
          // Granted exactly when the money is there.
          expect(reservation !== null).toBe(before !== null && amount <= before);
          if (reservation) inFlight.push({ reservation, amount });
        }

        const held = inFlight.reduce((sum, call) => sum + call.amount, 0);
        expect(budget.spent()).toBe(settled);
        expect(budget.spent()).toBeLessThanOrEqual(limit);
        // What is spent and what is promised to calls in flight never pass the limit.
        expect(settled + held).toBeLessThanOrEqual(limit);
        expect(budget.remaining()).toBe(limit - settled - held);
      }

      expect(budget.overrun()).toBe(0);
    },
  );
});
