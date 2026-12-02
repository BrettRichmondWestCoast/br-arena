// The game's server: it hands out the built game as web pages, and runs
// online matches over a WebSocket on the same port.
//
//   npm run build && npm run serve       (then open http://localhost:8080)
//
// Games are made by the players: one names a game and makes it, and it is in
// the list (at LIST_PATH) for anyone else to pick and join, until the last
// person in it leaves. See lobby.ts.

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { type ClientMsg, LIST_PATH, NET_PATH, type NetMode } from '../src/net/protocol';
import { TICK_DT } from '../src/sim/constants';
import { TEAMS_SCALE, buildTerrain } from '../src/sim/maps/duneSea';
import { Lobby, type Place } from './lobby';

const PORT = Number(process.env.PORT) || 8080;
const ROOT = resolve(process.env.GAME_DIR ?? 'dist');
/** How often every connection is asked whether it is still there; one that has not answered by the next time is dropped. */
const HEARTBEAT_MS = 15_000;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

console.log('Building the ground…');
const small = buildTerrain(1);
const big = buildTerrain(TEAMS_SCALE);
const lobby = new Lobby((mode: NetMode) => (mode === 'teams' || mode === 'duos' ? big : small));

const http = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  // The list of games. (It is also how the game tells that this is a server that plays online.)
  if (path === LIST_PATH) {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(lobby.list()));
    return;
  }
  // Only ever a file under the game's own folder.
  let file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server: http, path: NET_PATH, maxPayload: 64 * 1024 });
/** Connections that have answered since they were last asked. */
const alive = new WeakSet<object>();
wss.on('connection', (socket) => {
  let place: Place | null = null;
  alive.add(socket);
  socket.on('pong', () => alive.add(socket));
  const peer = {
    send: (m: unknown) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
    },
  };
  socket.on('message', (data) => {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(String(data)) as ClientMsg;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'host' || msg.t === 'join') {
      // (One game to a connection.)
      if (place) return;
      const got = msg.t === 'host' ? lobby.host(peer, msg) : lobby.join(peer, msg);
      if (typeof got === 'string') socket.close(4001, got);
      else place = got;
    } else if (place) {
      place.room.receive(place.human, msg);
    }
  });
  socket.on('close', () => {
    if (place) lobby.leave(place);
    place = null;
  });
  socket.on('error', () => socket.close());
});

// Drop whoever has stopped answering (a laptop shut, a line gone), so their games do not stay in the list.
setInterval(() => {
  for (const socket of wss.clients) {
    if (!alive.has(socket)) {
      socket.terminate();
      continue;
    }
    alive.delete(socket);
    socket.ping();
  }
}, HEARTBEAT_MS);

// A hundred and twenty ticks a second, however unevenly the timer fires.
let last = performance.now();
let owed = 0;
setInterval(() => {
  const now = performance.now();
  owed += (now - last) / 1000;
  last = now;
  // (After a long stall, carry on from here rather than race to catch up.)
  if (owed > 0.25) owed = 0.25;
  while (owed >= TICK_DT) {
    owed -= TICK_DT;
    lobby.tick();
  }
}, 4);

http.listen(PORT, () => console.log(`The Pit is at http://localhost:${PORT}`));
