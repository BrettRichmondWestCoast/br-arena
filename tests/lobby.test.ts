import { describe, expect, it } from 'vitest';
import { Lobby, MAX_GAMES, type Place, SAY_BAD, SAY_FULL, SAY_GONE, SAY_TOO_MANY } from '../server/lobby';
import type { NetMode, ServerMsg } from '../src/net/protocol';
import { TICK_DT } from '../src/sim/constants';
import { TEAMS_SCALE, buildTerrain } from '../src/sim/maps/duneSea';
import type { Heightfield } from '../src/sim/terrain';
import { NOBODY } from '../src/sim/types';

const terrains: Partial<Record<'small' | 'big', Heightfield>> = {};
const terrainFor = (mode: NetMode): Heightfield => {
  const big = mode === 'teams' || mode === 'duos';
  return (terrains[big ? 'big' : 'small'] ??= buildTerrain(big ? TEAMS_SCALE : 1));
};

/** Somebody's end of the line: everything they have been told. */
class Inbox {
  readonly got: ServerMsg[] = [];
  readonly peer = { send: (m: ServerMsg) => this.got.push(JSON.parse(JSON.stringify(m)) as ServerMsg) };
  last<T extends ServerMsg['t']>(t: T): Extract<ServerMsg, { t: T }> | undefined {
    for (let i = this.got.length - 1; i >= 0; i--) if (this.got[i].t === t) return this.got[i] as Extract<ServerMsg, { t: T }>;
    return undefined;
  }
  has(t: ServerMsg['t']): boolean {
    return this.got.some((m) => m.t === t);
  }
}

/** A server's games on a made-up clock, run as the real one runs them. */
class Server {
  time = 0;
  readonly lobby: Lobby;
  constructor(max = MAX_GAMES) {
    this.lobby = new Lobby(terrainFor, max, () => 4242, () => this.time);
  }
  run(seconds: number): void {
    for (let i = 0, n = Math.round(seconds / TICK_DT); i < n; i++) {
      this.time += TICK_DT;
      this.lobby.tick();
    }
  }
  host(mode: NetMode, game = '', name = '', bots = true, hard = false): [Place, Inbox] {
    const inbox = new Inbox();
    const got = this.lobby.host(inbox.peer, { t: 'host', game, mode, bots, hard, name });
    if (typeof got === 'string') throw new Error(got);
    return [got, inbox];
  }
  join(id: number, name = ''): [Place, Inbox] {
    const inbox = new Inbox();
    const got = this.lobby.join(inbox.peer, { t: 'join', id, name });
    if (typeof got === 'string') throw new Error(got);
    return [got, inbox];
  }
}

describe('the server browser', () => {
  it('lists a game by the name it was given, run by whoever made it, until the last person leaves', () => {
    const server = new Server();
    expect(server.lobby.list()).toEqual({ online: true, games: [] });
    const [a] = server.host('royale', '  Friday   <night>  ', 'Brett');
    const games = server.lobby.list().games;
    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({ id: a.id, name: 'Friday night', mode: 'royale', bots: true, hard: false, n: 1, max: 6, playing: false, host: 'Brett' });
    // A second joins it; when the one who made it goes, the game is the second's, and still listed.
    const [b] = server.join(a.id, 'Mike');
    expect(server.lobby.list().games[0].n).toBe(2);
    server.lobby.leave(a);
    expect(server.lobby.list().games[0]).toMatchObject({ n: 1, host: 'Mike' });
    server.lobby.leave(b);
    expect(server.lobby.list().games).toEqual([]);
    expect(server.lobby.rooms.size).toBe(0);
  });

  it('names a game after whoever made it if they did not name it, and calls nameless people by number', () => {
    const server = new Server();
    server.host('deathmatch', '', 'Brett');
    server.host('duos', '   ', '');
    const names = server.lobby.list().games.map((g) => [g.name, g.host]);
    expect(names).toContainEqual(["Brett's game", 'Brett']);
    expect(names).toContainEqual(["Player 1's game", 'Player 1']);
  });

  it('waits in a battle royale lobby until whoever runs it starts the match, with no countdown', () => {
    const server = new Server();
    const [a, ia] = server.host('royale', 'Pit party', 'Host');
    server.run(1);
    // Alone with bots is enough to start, but nothing starts by itself.
    expect(a.room.world).toBeNull();
    let wait = ia.last('wait')!;
    expect(wait).toMatchObject({ game: 'Pit party', n: 1, need: 1, max: 6, host: true, names: ['Host'] });
    expect(wait.in).toBeUndefined();
    const [b, ib] = server.join(a.id, 'Guest');
    const [, ic] = server.join(a.id);
    server.run(30);
    expect(a.room.world).toBeNull();
    expect(ib.last('wait')).toMatchObject({ host: false, names: ['Host', 'Guest', 'Player 3'], n: 3 });
    expect(ib.last('wait')!.in).toBeUndefined();
    // Somebody else asking to start it does nothing.
    a.room.receive(b.human, { t: 'begin' });
    expect(a.room.world).toBeNull();
    // Whoever runs it starts it, for all three.
    a.room.receive(a.human, { t: 'begin' });
    expect(a.room.world).toBeTruthy();
    for (const inbox of [ia, ib, ic]) expect(inbox.last('start')).toMatchObject({ mode: 'royale', game: 'Pit party' });
    expect(server.lobby.list().games[0].playing).toBe(true);
    // Someone joining now is in the next one, and is told so.
    const [d, id] = server.join(a.id, 'Late');
    expect(d.human.id).toBe(NOBODY);
    wait = id.last('wait')!;
    expect(wait.busy).toBe(true);
    expect(id.has('start')).toBe(false);
  });

  it('hands the lobby to whoever has been in it longest when the one running it leaves', () => {
    const server = new Server();
    const [a] = server.host('teams', 'Squads', 'First');
    const [b, ib] = server.join(a.id, 'Second');
    server.join(a.id, 'Third');
    expect(ib.last('wait')!.host).toBe(false);
    server.lobby.leave(a);
    expect(ib.last('wait')).toMatchObject({ host: true, names: ['Second', 'Third'] });
    expect(server.lobby.list().games[0].host).toBe('Second');
    // (And the one who left can no longer start it.)
    a.room.receive(a.human, { t: 'begin' });
    expect(a.room.world).toBeNull();
    b.room.receive(b.human, { t: 'begin' });
    expect(b.room.world).toBeTruthy();
  });

  it('gives the lobby to whoever is waiting when everyone playing leaves mid-match, without starting by itself', () => {
    const server = new Server();
    const [a] = server.host('royale', 'Midway', 'A');
    a.room.receive(a.human, { t: 'begin' });
    expect(a.room.world).toBeTruthy();
    const [b, ib] = server.join(a.id, 'B');
    expect(ib.last('wait')!.busy).toBe(true);
    server.lobby.leave(a);
    expect(b.room.world).toBeNull();
    expect(ib.last('wait')).toMatchObject({ host: true, names: ['B'], n: 1 });
    expect(ib.last('wait')!.busy).toBeUndefined();
    server.run(20);
    expect(b.room.world).toBeNull();
    expect(ib.has('start')).toBe(false);
    b.room.receive(b.human, { t: 'begin' });
    expect(b.room.world).toBeTruthy();
  });

  it('tells whoever is waiting for the next match when people leave the one being played', () => {
    const server = new Server();
    const [a] = server.host('royale', 'Busy', 'A');
    server.join(a.id, 'B');
    a.room.receive(a.human, { t: 'begin' });
    const [c] = server.join(a.id, 'C');
    const [, id] = server.join(a.id, 'D');
    expect(id.last('wait')).toMatchObject({ busy: true, n: 4, names: ['A', 'B', 'C', 'D'] });
    // Someone waiting goes, and so does whoever ran the game, who was playing: the match goes on.
    server.lobby.leave(c);
    server.lobby.leave(a);
    expect(a.room.world).toBeTruthy();
    expect(id.last('wait')).toMatchObject({ busy: true, n: 2, names: ['B', 'D'] });
    expect(server.lobby.list().games[0]).toMatchObject({ n: 2, host: 'B' });
  });

  it('starts the next match by itself once the last is decided, with whoever was waiting for it', () => {
    const server = new Server();
    const [a, ia] = server.host('royale', 'Again', 'A', false);
    const [b] = server.join(a.id, 'B');
    a.room.receive(a.human, { t: 'begin' });
    const first = a.room.world!;
    const [c, ic] = server.join(a.id, 'C');
    expect(c.human.id).toBe(NOBODY);
    // B goes: A has won, and the next match follows a little later with C in it.
    server.lobby.leave(b);
    server.run(0.2);
    expect(first.over).toBe(true);
    server.run(16);
    expect(a.room.world).not.toBe(first);
    expect(ic.last('start')).toMatchObject({ game: 'Again' });
    expect(ia.got.filter((m) => m.t === 'start')).toHaveLength(2);
  });

  it('needs two people before a game without bots can be started', () => {
    const server = new Server();
    const [a, ia] = server.host('royale', 'Just us', 'A', false);
    expect(ia.last('wait')).toMatchObject({ need: 2, n: 1, host: true });
    expect(ia.last('wait')!.hard).toBeUndefined();
    a.room.receive(a.human, { t: 'begin' });
    expect(a.room.world).toBeNull();
    server.join(a.id, 'B');
    a.room.receive(a.human, { t: 'begin' });
    expect(a.room.world).toBeTruthy();
    expect(a.room.world!.players).toBe(2);
  });

  it('starts a deathmatch the moment it is made, and lets people drop in', () => {
    const server = new Server();
    const [a, ia] = server.host('deathmatch', 'Open arena', 'A', true, true);
    expect(a.room.world).toBeTruthy();
    expect(ia.last('start')).toMatchObject({ mode: 'deathmatch', game: 'Open arena', hard: true });
    expect(server.lobby.list().games[0]).toMatchObject({ playing: true, hard: true, bots: true });
    const [b, ib] = server.join(a.id, 'B');
    expect(b.human.id).not.toBe(NOBODY);
    expect(ib.last('start')).toMatchObject({ game: 'Open arena' });
  });

  it('says why when a game cannot be joined or made', () => {
    const server = new Server(2);
    const [a] = server.host('royale', 'Full house');
    for (let i = 0; i < 5; i++) server.join(a.id);
    expect(server.lobby.list().games[0].n).toBe(6);
    expect(server.lobby.join(new Inbox().peer, { t: 'join', id: a.id })).toBe(SAY_FULL);
    expect(server.lobby.join(new Inbox().peer, { t: 'join', id: 999 })).toBe(SAY_GONE);
    expect(server.lobby.join(new Inbox().peer, { t: 'join', id: 'x' as unknown as number })).toBe(SAY_GONE);
    expect(server.lobby.host(new Inbox().peer, { t: 'host', game: 'x', mode: 'chess' as NetMode })).toBe(SAY_BAD);
    server.host('duos');
    expect(server.lobby.list().full).toBe(true);
    expect(server.lobby.host(new Inbox().peer, { t: 'host', game: 'one too many', mode: 'royale' })).toBe(SAY_TOO_MANY);
    // The full one is listed after the one that can still be joined.
    expect(server.lobby.list().games.map((g) => g.name)).toEqual(["Player 1's game", 'Full house']);
  });

  it('runs several games at once, each its own match', () => {
    const server = new Server();
    const [a] = server.host('royale', 'One');
    const [b] = server.host('royale', 'Two');
    a.room.receive(a.human, { t: 'begin' });
    b.room.receive(b.human, { t: 'begin' });
    const before = [a.room.world!.tick, b.room.world!.tick];
    server.run(1);
    expect(a.room.world).not.toBe(b.room.world);
    expect(a.room.world!.tick - before[0]).toBe(120);
    expect(b.room.world!.tick - before[1]).toBe(120);
  });
});
