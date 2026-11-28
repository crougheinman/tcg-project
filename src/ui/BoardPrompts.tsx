import { AnimatePresence } from 'framer-motion';
import { getDef } from '../cards/cards';
import { availableMana } from '../engine/rules';
import type { Action, CardInstance, GameState, PlayerId } from '../engine/types';
import type { HelpPageId } from '../rulebook/content';
import { CastOptions } from './CastOptions';
import type { Event, Mode } from './interaction';
import { ScryPrompt } from './ScryPrompt';
import { ZoneViewer } from './ZoneViewer';

export type Zone = 'deck' | 'graveyard' | 'oppGraveyard';

interface Props {
  game: GameState;
  localId: PlayerId;
  myTurnToAct: boolean;
  /** The interaction machine's current mode (a cast waiting on its options shows CastOptions). */
  mode: Mode;
  zone: Zone | null;
  onCloseZone: () => void;
  canUnearth: (c: CardInstance) => boolean;
  canFlashback: (c: CardInstance) => boolean;
  /** Held-aware press (ignored while the board is held) and a plain dispatch. */
  act: (a: Action) => void;
  dispatch: (a: Action) => void;
  send: (ev: Event) => void;
  openHelp: (page: HelpPageId) => void;
}

/** The pop-ups that ask the player something: the deck / graveyard viewer, the cast options, the Scry prompt. */
export function BoardPrompts({ game, localId, myTurnToAct, mode, zone, onCloseZone, canUnearth, canFlashback, act, dispatch, send, openHelp }: Props) {
  const me = game.players[localId];
  const opp = game.players[localId === 'A' ? 'B' : 'A'];
  const castCard = mode.kind === 'castOptions' ? me.hand.find((h) => h.iid === mode.iid) : undefined;
  const scrySeen = game.pending?.kind === 'scry' ? (game.pending.seen ?? 0) : 0;
  return (
    <>
      <AnimatePresence>
        {zone && (
          <ZoneViewer
            key={zone}
            title={zone === 'deck' ? 'Your Deck' : zone === 'graveyard' ? 'Graveyard' : "Opponent's Graveyard"}
            cards={zone === 'deck' ? me.library : zone === 'graveyard' ? me.graveyard : opp.graveyard}
            onClose={onCloseZone}
            unearth={
              zone === 'graveyard'
                ? {
                    can: canUnearth,
                    cast: (c) => {
                      onCloseZone();
                      act({ type: 'unearth', iid: c.iid });
                    },
                  }
                : undefined
            }
            flashback={
              zone === 'graveyard'
                ? {
                    can: canFlashback,
                    cast: (c) => {
                      onCloseZone();
                      dispatch({ type: 'castSorcery', iid: c.iid });
                    },
                  }
                : undefined
            }
          />
        )}
      </AnimatePresence>

      {castCard && !game.pending && (
        <CastOptions
          def={getDef(castCard.def)}
          mana={availableMana(me)}
          onCancel={() => send({ type: 'cancelMode' })}
          onHelp={() => openHelp('cast-options')}
          onCast={(o) => send({ type: 'castChosen', opts: o })}
        />
      )}
      {game.pending?.kind === 'scry' && myTurnToAct && me.library[scrySeen] && (
        <ScryPrompt
          card={me.library[scrySeen]}
          index={scrySeen}
          total={scrySeen + (game.pending.left ?? 1)}
          onKeep={() => dispatch({ type: 'scry', bottom: false })}
          onBottom={() => dispatch({ type: 'scry', bottom: true })}
          onHelp={() => openHelp('effects')}
        />
      )}
    </>
  );
}
