// The server's list of games: anyone can make one, give it a name, and be
// its first player; everyone else picks it out of the list and joins it. A
// game is gone from the list the moment the last person leaves it. Like
// room.ts this knows nothing about sockets, so the tests can use it as it is.

import {
  type ClientMsg,
  type GameInfo,
  type GameList,
  NET_MODES,
  type NetMode,
  cleanGameName,
  cleanName,
  playerLabel,
} from '../src/net/protocol';
import type { Heightfield } from '../src/sim/terrain';
import { type Human, type Peer, Room } from './room';

/** The most games one server runs at once. */
export const MAX_GAMES = 20;

/** Why somebody could not have what they asked for: said to them as their connection is closed. */
export const SAY_FULL = 'That game is full. Pick another, or make your own.';
export const SAY_GONE = 'That game has closed. Pick another, or make your own.';
export const SAY_BAD = 'This server does not play that.';
export const SAY_TOO_MANY = 'There are too many games on this server right now. Join one of them instead.';

/** Where somebody is: the game, and who they are in it. */
export interface Place {
  id: number;
  room: Room;
  human: Human;
}

export class Lobby {
  readonly rooms = new Map<number, Room>();
  private next = 1;

  constructor(
    /** The ground each kind of game is played on: made once, and shared by every game of that kind. */
    private readonly terrainFor: (mode: NetMode) => Heightfield,
    readonly maxGames = MAX_GAMES,
    /** For the tests: the same seed every match, and a clock of their own. */
    private readonly seed?: () => number,
    private readonly clock?: () => number,
  ) {}

  /** Every game, the ones that can be joined first, then those waiting to start, then the oldest. */
  list(): GameList {
    const games: GameInfo[] = [];
    for (const [id, room] of this.rooms) games.push(room.info(id));
    const order = (g: GameInfo): number => (g.n >= g.max ? 2 : 0) + (g.playing ? 1 : 0);
    games.sort((a, b) => order(a) - order(b) || a.id - b.id);
    const list: GameList = { online: true, games };
    if (this.rooms.size >= this.maxGames) list.full = true;
    return list;
  }

  /** Make a new game and put whoever asked in it as its first player; or say why not. */
  host(peer: Peer, msg: Extract<ClientMsg, { t: 'host' }>): Place | string {
    const mode = msg.mode;
    if (!NET_MODES.includes(mode)) return SAY_BAD;
    if (this.rooms.size >= this.maxGames) return SAY_TOO_MANY;
    const name = cleanName(msg.name);
    const room = new Room(mode, this.terrainFor(mode), undefined, this.seed, this.clock);
    room.hosted = true;
    room.fill = msg.bots !== false;
    // (Nobody called it anything: it is whoever made it's.)
    room.name = cleanGameName(msg.game) || cleanGameName(`${name || playerLabel(1)}'s game`);
    const id = this.next++;
    this.rooms.set(id, room);
    const human = room.join(peer, room.fill && msg.hard === true, name);
    return { id, room, human };
  }

  /** Put somebody in a game from the list; or say why not. */
  join(peer: Peer, msg: Extract<ClientMsg, { t: 'join' }>): Place | string {
    const id = msg.id;
    const room = typeof id === 'number' ? this.rooms.get(id) : undefined;
    if (!room) return SAY_GONE;
    if (room.full) return SAY_FULL;
    const human = room.join(peer, false, msg.name);
    return { id, room, human };
  }

  /** Somebody has gone. The last out closes the game. */
  leave(place: Place): void {
    place.room.leave(place.human);
    if (place.room.humans.length === 0 && this.rooms.get(place.id) === place.room) this.rooms.delete(place.id);
  }

  /** One tick of every game. Call this 120 times a second. */
  tick(): void {
    for (const room of this.rooms.values()) {
      room.beat();
      room.tick();
    }
  }
}
