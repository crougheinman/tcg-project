import { legalActions } from '../engine/rules';
import type { GameState, PlayerId } from '../engine/types';

// What the player may do with each card right now, asked of the ENGINE instead of re-derived in the UI. Everything here is read
// off `legalActions(game, pid)`, the same list the AI and the validator agree on, so a card the Board lights up is a card the
// engine will accept, and the other way round. (Board used to keep its own copies of these rules: they drifted, for example
// a Take Counter could look playable with only hexproof targets.)
//
// Not here, on purpose: WHICH target or option to pick. That stays a UI flow (the Board walks the player through it with
// `legalTargets` and `castCost`); this module only says whether the card can be used at all.

export interface PlayOptions {
  /** Hand cards that can be played or cast now: lands, creatures, equipment, and spells with at least one legal cast. */
  playable: ReadonlySet<string>;
  /** Hand cards that can be cycled now. */
  cyclable: ReadonlySet<string>;
  /** Battlefield creatures with an activated ability usable now. */
  activatable: ReadonlySet<string>;
  /** Equipment in play that can be attached to some creature now. */
  equippable: ReadonlySet<string>;
  /** Graveyard creatures that can be unearthed now. */
  unearthable: ReadonlySet<string>;
  /** Graveyard spells that can be cast with flashback now. */
  flashbackable: ReadonlySet<string>;
}

const EMPTY: PlayOptions = {
  playable: new Set(),
  cyclable: new Set(),
  activatable: new Set(),
  equippable: new Set(),
  unearthable: new Set(),
  flashbackable: new Set(),
};

/** Everything `pid` can do with a card now. All empty when it is not `pid`'s move, a choice is pending, or the game is over. */
export function playOptions(game: GameState, pid: PlayerId): PlayOptions {
  const actions = legalActions(game, pid);
  if (actions.length === 0) return EMPTY;
  const grave = new Set(game.players[pid].graveyard.map((c) => c.iid));
  const playable = new Set<string>();
  const cyclable = new Set<string>();
  const activatable = new Set<string>();
  const equippable = new Set<string>();
  const unearthable = new Set<string>();
  const flashbackable = new Set<string>();
  for (const a of actions) {
    switch (a.type) {
      case 'playLand':
      case 'castCreature':
      case 'castEquipment':
        playable.add(a.iid);
        break;
      case 'castSorcery':
        (grave.has(a.iid) ? flashbackable : playable).add(a.iid);
        break;
      case 'cycle':
        cyclable.add(a.iid);
        break;
      case 'activate':
        activatable.add(a.iid);
        break;
      case 'equip':
        equippable.add(a.equipment);
        break;
      case 'unearth':
        unearthable.add(a.iid);
        break;
    }
  }
  return { playable, cyclable, activatable, equippable, unearthable, flashbackable };
}
