import { afterEach, describe, expect, it } from 'vitest';
import { CARDS, getDef, patchCard, registerCard, unregisterCard } from '../cards';

// The card registry changes only through registerCard / unregisterCard / patchCard (tests and the QA harness).

describe('card registry helpers', () => {
  afterEach(() => unregisterCard('reg_test_card'));

  it('registers a card of its own and removes it again', () => {
    registerCard({ id: 'reg_test_card', name: 'Probe', type: 'creature', cost: 1, power: 1, toughness: 1 });
    expect(getDef('reg_test_card').name).toBe('Probe');
    unregisterCard('reg_test_card');
    expect(() => getDef('reg_test_card')).toThrow(/Unknown card def/);
  });

  it('registering the same id again replaces the card (a test helper may run for every case)', () => {
    registerCard({ id: 'reg_test_card', name: 'One', type: 'creature', cost: 1, power: 1, toughness: 1 });
    registerCard({ id: 'reg_test_card', name: 'Two', type: 'creature', cost: 1, power: 2, toughness: 2 });
    expect(getDef('reg_test_card').name).toBe('Two');
  });

  it('refuses the id of a shipped card, so a test card can never shadow a real one', () => {
    expect(() => registerCard({ id: 'kunoichi', name: 'Fake', type: 'creature', cost: 1, power: 1, toughness: 1 })).toThrow(/shipped card/);
    expect(() => unregisterCard('kunoichi')).toThrow(/shipped card/);
    expect(getDef('kunoichi').name).not.toBe('Fake');
  });

  it('patchCard changes a copy and the returned function puts the original object back', () => {
    const original = CARDS.cinderbolt;
    const before = (original.effect as { amount: number }).amount;
    const restore = patchCard('cinderbolt', { effect: { type: 'damage', amount: before + 5, targets: 'any' } });
    expect((getDef('cinderbolt').effect as { amount: number }).amount).toBe(before + 5);
    expect((original.effect as { amount: number }).amount).toBe(before); // the shipped object was never edited
    restore();
    expect(CARDS.cinderbolt).toBe(original);
  });

  it('patchCard on an unknown card throws', () => {
    expect(() => patchCard('no_such_card', { cost: 1 })).toThrow(/Unknown card def/);
  });
});
