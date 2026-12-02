// What the two ends of an online match say to each other. Everything is
// JSON over one WebSocket.
//
// The server runs the one true simulation. A player's machine sends what
// they are holding down, one `UserCmd` for every tick, numbered; the server
// answers thirty times a second with where everybody is, which numbered
// command of yours it has got to, and what has happened since it last said.

import { type GameEvent, PLAYER, type UserCmd } from '../sim/types';

/** Where on the server the game is talked to. */
export const NET_PATH = '/play';
/** Ticks between one account of the world and the next: thirty a second. */
/** How far in the past everybody else is drawn, seconds: room to draw them between two accounts. */
export const INTERP_DELAY = 0.1;
export const SNAP_TICKS = 4;
/** How many people a match waits for. */
/** The most people in one match. */
export const NET_PLAYERS = 6;

/** Everyone in a match: who each is on the server, which number player, and what they call themselves ('' if nothing). */
export type Who = [id: number, num: number, name?: string][];

/** What to call someone who has not said what they are called: by the order they arrived in. */
export function playerLabel(num: number): string {
  return `Player ${num}`;
}

/** The longest a name may be. */
export const NAME_MAX = 16;

/** A name as it may be shown to other people: one line, no longer than that, and nothing that is not text. */
export function cleanName(name: unknown, max = NAME_MAX): string {
  if (typeof name !== 'string') return '';
  return name
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2066-\u2069<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** The games that can be played online. */
export type NetMode = 'deathmatch' | 'royale' | 'teams' | 'duos';
export const NET_MODES: readonly NetMode[] = ['deathmatch', 'royale', 'duos', 'teams'];

/** The longest a game's name may be. */
export const GAME_NAME_MAX = 24;

/** A game's name as it may be shown in the list: the same rules as a player's, a little longer. */
export function cleanGameName(name: unknown): string {
  return cleanName(name, GAME_NAME_MAX);
}

/** Where on the server the list of games is: also how the game tells that it is being served by one. */
export const LIST_PATH = '/online';

/** One game in the server browser. */
export interface GameInfo {
  id: number;
  name: string;
  mode: NetMode;
  /** Bots make up the numbers; and whether they are the hard ones. */
  bots: boolean;
  hard: boolean;
  /** People in it, and the most it takes. */
  n: number;
  max: number;
  /** A match is being played (a battle royale's newcomers wait for the next). */
  playing: boolean;
  /** What whoever is running it calls themselves. */
  host: string;
}

/** What the list says. */
export interface GameList {
  online: true;
  games: GameInfo[];
  /** No room for another game on this server. */
  full?: boolean;
}

export type ClientMsg =
  /**
   * Make a game of your own, called `game`, and be its first player: it is in the list for anyone to
   * join until the last person leaves it. `bots` false: just the people, with no bots to make up the
   * numbers. `hard`: the bots are the hard ones.
   */
  | { t: 'host'; game: string; mode: NetMode; bots?: boolean; hard?: boolean; name?: string }
  /** Join a game from the list, by its id. */
  | { t: 'join'; id: number; name?: string }
  /** Whoever runs a game, in its lobby: start the match now, with everyone who is here. */
  | { t: 'begin' }
  /** One or more commands, oldest first: each is [number, forward, right, buttons, yaw, pitch]. */
  /** `v`: the server tick at which this player is being shown everybody else, as of the last of these commands. */
  | { t: 'cmd'; c: number[][]; v?: number }
  | { t: 'pong'; s: number }
  /** Once a match is decided: another, please. */
  | { t: 'again' };

export interface Snapshot {
  t: 'snap';
  /** The tick this describes. */
  k: number;
  /** The number of the last command of yours that had been acted on by then. */
  ack: number;
  /** How long word takes to reach you and come back, in seconds, as the server measures it. */
  rtt: number;
  /** You, exactly: see packSelf. */
  me: number[];
  /** The edge: [radius, progress]. */
  z: [radius: number, progress: number, elapsed: number];
  /** The most spare lives anyone may hold; whether the match is over. */
  cap: number;
  over: boolean;
  /** Deathmatch: everybody's kills, in the order of `e`. */
  s?: number[];
  /** Everybody, by who they are on the server (the first is its player, then each target): see packBody. */
  e: number[][];
  /** What is lying about to be picked up: [id, kind (0 health, 1 damage), x, y, z, falling]. */
  p: number[][];
  /** Each team's spare lives, or -1 for one that is out. */
  l: number[];
  /** What has happened since the last of these, each with the tick it happened on. */
  ev: [number, GameEvent][];
}

export type ServerMsg =
  /**
   * Not in a match yet. `n` people are here and `need` are needed; `in`, once there are enough, is
   * the seconds until it starts; `busy`, that one is being played and you are in the next.
   * In a game from the list: `game` is its name, `max` the most it takes, `names` what everyone in it
   * calls themselves (first, whoever runs it), and `host` that you are the one who starts it.
   */
  | {
      t: 'wait';
      mode: NetMode;
      n: number;
      need: number;
      in?: number;
      busy?: boolean;
      hard?: boolean;
      game?: string;
      max?: number;
      names?: string[];
      host?: boolean;
    }
  /**
   * A match is starting: everything needed to build the same one. `slot` is
   * who you are on the server (PLAYER, or the id of a target), and `who` all
   * the people: where each is on the server, and which number player they are.
   * `fill`: bots make up the numbers (and `bots` is how many skiers there are). `game`: the name of a game from the list.
   */
  | { t: 'start'; mode: NetMode; seed: number; bots: number; fill: boolean; hard?: boolean; slot: number; who: Who; game?: string }
  /** Somebody has come or gone: all the people, as in `start`. */
  | { t: 'who'; who: Who }
  | Snapshot
  | { t: 'ping'; s: number }
  /** The other player has left. */
  | { t: 'gone' };

// --- commands ----------------------------------------------------------------

const B_SKI = 1;
const B_BOOST = 2;
const B_ATTACK = 4;
const B_PULSE = 8;
const B_BURST = 16;

export function packCmd(seq: number, c: UserCmd): number[] {
  const bits = (c.ski ? B_SKI : 0) | (c.boost ? B_BOOST : 0) | (c.attack ? B_ATTACK : 0) | (c.pulse ? B_PULSE : 0) | (c.burst ? B_BURST : 0);
  return [seq, c.forward, c.right, bits, c.yaw, c.pitch];
}

/** Read a command off the wire into `out`, trusting nothing about it. Returns its number, or -1 if it is no command at all. */
export function unpackCmd(a: unknown, out: UserCmd): number {
  if (!Array.isArray(a) || a.length < 6) return -1;
  for (let i = 0; i < 6; i++) if (typeof a[i] !== 'number' || !Number.isFinite(a[i])) return -1;
  const [seq, forward, right, bits, yaw, pitch] = a as number[];
  out.forward = Math.max(-1, Math.min(1, forward));
  out.right = Math.max(-1, Math.min(1, right));
  out.ski = (bits & B_SKI) !== 0;
  out.boost = (bits & B_BOOST) !== 0;
  out.attack = (bits & B_ATTACK) !== 0;
  out.pulse = (bits & B_PULSE) !== 0;
  out.burst = (bits & B_BURST) !== 0;
  out.yaw = yaw;
  out.pitch = Math.max(-1.6, Math.min(1.6, pitch));
  return seq;
}

// --- who is who ---------------------------------------------------------------

/**
 * Every machine has itself as the player and everyone else as a target, so
 * for anyone but the server's own player the two are the other way about:
 * they are a target there, and its player is where they would be here.
 * This turns one side's name for somebody into the other's (it is its own
 * reverse). `slot` is who this machine's player is on the server.
 */
export function mapId(id: number, slot: number): number {
  if (slot === PLAYER) return id;
  return id === PLAYER ? slot : id === slot ? PLAYER : id;
}

// --- bodies ------------------------------------------------------------------------

/** Flags in a body as everyone is told of it. */
export const E_UP = 1;
export const E_OUT = 2;
export const E_SKIING = 4;
export const E_BOOSTING = 8;
export const E_GROUND = 16;

/** Flags in your own, which is told exactly. */
export const S_GROUND = 1;
export const S_JOLTED = 2;
export const S_BOUNDS = 4;
export const S_HOT = 8;
export const S_IN = 16;
export const S_DOWN = 32;

export const r2 = (x: number): number => Math.round(x * 100) / 100;
