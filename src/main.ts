import './style.css';
import { Game } from './game';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const ui = document.getElementById('ui') as HTMLElement;

function fail(message: string): void {
  const box = document.createElement('div');
  box.className = 'fatal';
  box.textContent = message;
  document.body.append(box);
}

try {
  const game = new Game(canvas, ui);
  // Handy for poking at the game from the console, and used by automated checks.
  (window as unknown as { game: Game }).game = game;
  game.init().catch((err: unknown) => {
    console.error(err);
    fail(`The arena failed to load: ${err instanceof Error ? err.message : String(err)}`);
  });
} catch (err) {
  console.error(err);
  fail('This browser could not start WebGL, which the game needs. Try a current version of Chrome, Edge, Firefox or Safari.');
}
