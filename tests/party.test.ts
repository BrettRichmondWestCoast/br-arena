import { describe, expect, it } from 'vitest';
import { PLAYER } from '../src/sim/types';
import { GLIDE_HOVER } from '../src/sim/constants';
import { advanceZone } from '../src/sim/zone';
import { Table, aim, faceOff } from './net.test';

describe('an online match with more than two in it', () => {
  it('lets people come and go from a deathmatch while it is being played', () => {
    for (const alone of [false, true]) {
      // One person is enough to have a deathmatch going.
      const table = new Table('deathmatch', 0.03, 4242, alone ? 1 : 0, 1);
      const [a] = table.seats;
      table.run(0.5);
      const w = table.room.world!;
      expect(a.world).toBeTruthy();
      expect(a.slot).toBe(PLAYER);
      const up = (): number => w.targets.filter((t) => t.body && t.alive).length;
      const before = up();
      // Two more turn up, one after the other, and are in it at once.
      const b = table.sit();
      table.run(0.5);
      const c = table.sit();
      table.run(1);
      expect(table.room.world).toBe(w);
      expect(b.world && c.world).toBeTruthy();
      expect(new Set([a.slot, b.slot, c.slot]).size).toBe(3);
      expect(w.targets[b.slot].human && w.targets[c.slot].human).toBe(true);
      expect(w.targets[b.slot].alive && w.targets[c.slot].alive).toBe(true);
      expect(up()).toBe(alone ? before + 2 : before);
      expect([...a.net.others.values()].sort()).toEqual([2, 3]);
      expect([...c.net.others.values()].sort()).toEqual([1, 2]);
      expect(c.net.num).toBe(3);
      // Each sees the others move, and themselves where the server has them.
      c.cmd.forward = 1;
      c.cmd.ski = true;
      table.run(1);
      const server = w.targets[c.slot].pos;
      const seen = a.world!.targets[[...a.net.others].find(([, n]) => n === 3)![0]].pos;
      expect(Math.hypot(seen.x - server.x, seen.z - server.z)).toBeLessThan(12);
      expect(Math.hypot(c.world!.player.origin.x - server.x, c.world!.player.origin.z - server.z)).toBeLessThan(6);
      // The second leaves: their place is a bot's again, or nobody's.
      const was = b.slot;
      table.leave(b);
      table.run(0.5);
      expect(w.targets[was].human).toBe(false);
      expect(w.targets[was].alive).toBe(!alone);
      expect([...a.net.others.values()]).toEqual([3]);
      // The first leaves too, whose place is the world's own: the match goes on without them.
      table.leave(a);
      table.run(0.5);
      expect(table.room.world).toBe(w);
      expect(w.player.down).toBe(true);
      // And someone new takes that place, and the number that came free.
      const d = table.sit();
      table.run(1);
      expect(d.slot).toBe(PLAYER);
      expect(d.net.num).toBe(1);
      expect(w.player.down).toBe(false);
      expect(d.world!.player.down).toBe(false);
      expect([...d.net.others.values()]).toEqual([3]);
      // When the last has gone there is no match; the next to come starts a new one.
      table.leave(c);
      table.leave(d);
      expect(table.room.world).toBeNull();
      table.sit();
      table.run(0.2);
      expect(table.room.world).toBeTruthy();
      expect(table.room.world).not.toBe(w);
    }
  });

  it('gathers people for a battle royale, starts it for all of them, and keeps latecomers for the next', () => {
    for (const alone of [false, true]) {
      const table = new Table('royale', 0.03, 4242, alone ? 1 : 0, 1, 8);
      const [a] = table.seats;
      table.run(1);
      expect(table.room.world).toBeNull();
      expect(a.waiting).toBe(1);
      // A second makes a match possible: it starts a few seconds on, with whoever else has come by then.
      const b = table.sit();
      table.run(3);
      expect(table.room.world).toBeNull();
      const c = table.sit();
      const d = table.sit();
      table.run(4);
      expect(table.room.world).toBeNull();
      table.run(1.5);
      const w = table.room.world!;
      expect(w).toBeTruthy();
      expect(new Set([a.slot, b.slot, c.slot, d.slot]).size).toBe(4);
      expect(w.targets.filter((t) => t.human).length).toBe(3);
      expect(w.players).toBe(alone ? 4 : 10);
      expect([...a.net.others.values()].sort()).toEqual([2, 3, 4]);
      // Without bots they start within sight of one another.
      if (alone) expect(Math.hypot(w.player.origin.x - w.targets[c.slot].pos.x, w.player.origin.z - w.targets[c.slot].pos.z)).toBeLessThan(400);
      // Someone who comes now waits for the next one.
      const e = table.sit();
      table.run(0.5);
      expect(e.world).toBeNull();
      // One leaves: a bot has their place, or they are out of it.
      const was = c.slot;
      table.leave(c);
      table.run(0.2);
      expect(w.targets[was].human).toBe(false);
      expect(w.targets[was].out).toBe(alone);
      expect(w.standing).toBe(alone ? 3 : 10);
      // The first leaves, whose place is the world's own: out of it, either way.
      table.leave(a);
      table.run(0.2);
      expect(w.player.alive).toBe(false);
      expect(table.room.world).toBe(w);
      if (alone) {
        // When one of the two left goes, the other has won; and the next match has the latecomer in it.
        table.leave(b);
        table.run(0.5);
        expect(w.over).toBe(true);
        expect(d.seen.some((x) => x.type === 'royaleOver' && x.won)).toBe(true);
        table.run(16);
        expect(table.room.world).not.toBe(w);
        expect(e.world).toBeTruthy();
        expect(table.room.world!.players).toBe(2);
      }
    }
  });

  it('puts everyone in the team game on one team', () => {
    const table = new Table('teams', 0.03, 4242, 0, 3, 2);
    table.run(2.6);
    const w = table.room.world!;
    const [a, b, c] = table.seats;
    expect(w.teams[0].members.sort()).toEqual([a.slot, b.slot, c.slot].sort());
    expect(c.world!.teams[0].members).toContain([...c.net.others.keys()][0]);
  });

  it('has hard bots when the first one in asks for them, and a team game whose ground goes faster', () => {
    const table = new Table('teams', 0.03, 4242, 0, 0, 0);
    table.sit(true);
    table.sit();
    table.run(0.3);
    const w = table.room.world!;
    expect(w.botHard).toBe(true);
    expect(w.zonePace).toBeGreaterThan(1.4);
    expect(new Table('royale', 0.03).room.world!.zonePace).toBe(1);
    expect(new Table('royale', 0.03).room.world!.botHard).toBe(false);
  });

  it('ends a deathmatch when someone gets to the score, tells everyone where they came, and starts another', () => {
    const table = new Table('deathmatch', 0.03, 4242, 1, 2);
    const [a, b] = table.seats;
    table.run(0.5);
    const w = table.room.world!;
    expect(w.scoreLimit).toBe(20);
    w.scoreLimit = 2;
    const guest = w.targets[b.slot];
    for (let k = 0; k < 2; k++) {
      faceOff(table);
      guest.health = 5;
      a.cmd.pulse = true;
      table.run(1.2, () => aim(a.cmd, { x: w.player.origin.x, y: w.player.origin.y + GLIDE_HOVER, z: w.player.origin.z }, guest.pos));
      a.cmd.pulse = false;
      expect(w.scores.get(PLAYER)).toBe(k + 1);
      // Everyone can see the score.
      expect(b.world!.scores.get(b.net.rival)).toBe(k + 1);
      expect(a.world!.scores.get(PLAYER)).toBe(k + 1);
      if (k === 0) table.run(5);
    }
    expect(w.over).toBe(true);
    expect(a.seen.find((e) => e.type === 'royaleOver')).toMatchObject({ won: true, place: 1 });
    expect(b.seen.find((e) => e.type === 'royaleOver')).toMatchObject({ won: false, place: 2 });
    // Nothing more is scored; and a little later there is a new match, with both in it.
    table.run(16);
    const next = table.room.world!;
    expect(next).not.toBe(w);
    expect(next.over).toBe(false);
    expect(next.scores.get(PLAYER) ?? 0).toBe(0);
    expect(a.world!.over).toBe(false);
    expect(next.targets[b.slot].human).toBe(true);
  });

  it('closes the solo game faster than it used to, most of all at the start, on less ground', () => {
    const w = new Table('royale', 0.03).room.world!;
    expect(w.zone.rim).toBeLessThan(800);
    // A minute after the edge reaches the rim, more than two fifths of the way in has gone.
    const z = { ...w.zone };
    advanceZone(z, 8 + 14 + 60);
    expect(z.radius).toBeLessThan(z.rim * 0.6);
    advanceZone(z, 180);
    expect(z.done).toBe(true);
  });
});

describe('teams online', () => {
  it('splits more people than a team holds between teams, and shows each their own side', () => {
    for (const [mode, size] of [['teams', 3], ['duos', 2]] as const) {
      const table = new Table(mode, 0.03, 4242, 0, 0, 2);
      const names = ['Ann', 'Bo', '', 'Dee <b>with a very long name</b>'];
      for (const name of names) table.sit(false, name);
      table.run(2.6);
      const w = table.room.world!;
      expect(w.mode).toBe(mode);
      expect(w.teams.every((team) => team.members.length === size)).toBe(true);
      const [a, b, c, d] = table.seats;
      const side = (id: number): number => w.teams.findIndex((team) => team.members.includes(id));
      // Two and two: first and third, second and fourth; and not next to each other on the rim.
      expect(side(a.slot)).toBe(side(c.slot));
      expect(side(b.slot)).toBe(side(d.slot));
      expect(side(a.slot)).toBe(0);
      expect(side(b.slot)).toBeGreaterThan(1);
      // Everyone has their own team first, themselves first in it, and the right person beside them.
      for (const [me, mate, foe] of [[a, c, b], [c, a, d], [b, d, a], [d, b, c]] as const) {
        const mine = me.world!.teams[0];
        expect(mine.id).toBe(0);
        expect(mine.members[0]).toBe(PLAYER);
        expect(mine.members.length).toBe(size);
        const mateHere = [...me.net.others].find(([, n]) => n === mate.net.num)![0];
        const foeHere = [...me.net.others].find(([, n]) => n === foe.net.num)![0];
        expect(mine.members).toContain(mateHere);
        expect(mine.members).not.toContain(foeHere);
        expect(new Set(me.world!.teams.flatMap((team) => team.members)).size).toBe(w.targets.length + 1);
      }
      // Names go round, cleaned up; someone with none has none.
      expect(b.net.names.get(PLAYER)).toBe('Bo');
      expect(b.net.names.get([...b.net.others].find(([, n]) => n === 1)![0])).toBe('Ann');
      expect([...a.net.names.values()].sort()).toEqual(['Ann', 'Bo', 'Dee b with a ver']);
      // The second pair's team is knocked out: they are told so, and their lives are seen to be gone.
      const theirs = w.teams[side(b.slot)];
      const before = w.standing;
      theirs.lives = 0;
      for (const id of theirs.members) (w as unknown as { downTarget(t: unknown, killer: number, fell: boolean): void }).downTarget(w.targets[id], -2, true);
      table.run(0.5);
      expect(theirs.out).toBe(true);
      for (const seat of [b, d]) {
        expect(seat.seen.find((e) => e.type === 'royaleOver')).toMatchObject({ won: false, place: before });
        expect(seat.world!.teams[0].out).toBe(true);
      }
      for (const seat of [a, c]) {
        expect(seat.seen.some((e) => e.type === 'royaleOver')).toBe(false);
        expect(seat.world!.teams[0].out).toBe(false);
        const down = seat.seen.find((e) => e.type === 'teamDown');
        expect(down && down.type === 'teamDown' && down.team).toBeGreaterThan(0);
      }
    }
  });

  it('plays a team game with nobody but the people, on two sides at least', () => {
    const table = new Table('teams', 0.03, 4242, 1, 0, 2);
    for (let i = 0; i < 3; i++) table.sit();
    table.run(2.6);
    const w = table.room.world!;
    const [a, b, c] = table.seats;
    expect(w.teams.length).toBe(2);
    expect(w.standing).toBe(2);
    expect(w.targets.filter((t) => t.body && !t.out).length).toBe(2);
    expect(a.world!.teams[0].members).toContain([...a.net.others].find(([, n]) => n === c.net.num)![0]);
    // Close enough to find each other.
    expect(Math.hypot(w.player.origin.x - w.targets[b.slot].pos.x, w.player.origin.z - w.targets[b.slot].pos.z)).toBeLessThan(400);
    // The one on their own goes: the other two have won.
    table.leave(b);
    table.run(0.5);
    expect(w.over).toBe(true);
    expect(a.seen.find((e) => e.type === 'royaleOver')).toMatchObject({ won: true });
    expect(c.seen.find((e) => e.type === 'royaleOver')).toMatchObject({ won: true });
  });
});
