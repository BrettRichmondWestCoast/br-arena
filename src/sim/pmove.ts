// Player movement.
//
// This is the classic arena-shooter movement model: ground friction plus
// acceleration towards a "wish" direction, the same acceleration rule in the
// air (which is what makes strafe-jumping and bunny-hopping possible), and a
// slide-move that clips velocity along whatever it runs into. It is driven
// purely by a UserCmd and a fixed timestep.

import { type CollisionWorld, MASK_PLAYER, Trace } from './collision';
import {
  DUCK_SPEED_SCALE,
  GRAVITY,
  MIN_WALK_NORMAL,
  type MoveTuning,
  OVERCLIP,
  PLAYER_DUCK_HEIGHT,
  PLAYER_HALF_WIDTH,
  PLAYER_HEIGHT,
  STEP_SIZE,
  STOP_SPEED,
  U,
} from './constants';
import type { GameEvent, JumpPad, PlayerState, UserCmd } from './types';
import { type Vec3, angleVectors, vcopy, vcross, vdot, vma, vnormalize, vscale, vset, vec3 } from './vec';

export interface MoveEnv {
  col: CollisionWorld;
  pads: readonly JumpPad[];
  tuning: MoveTuning;
  /** Holding jump re-jumps on landing. */
  autoHop: boolean;
  emit(e: GameEvent): void;
}

const tr = new Trace();
const mins = vec3(-PLAYER_HALF_WIDTH, 0, -PLAYER_HALF_WIDTH);
const maxs = vec3(PLAYER_HALF_WIDTH, PLAYER_HEIGHT, PLAYER_HALF_WIDTH);

const fwd = vec3();
const right = vec3();
const wishdir = vec3();
const tmp = vec3();
const end = vec3();
const dir = vec3();
const clipVel = vec3();
const endClipVel = vec3();
const endVel = vec3();
const startO = vec3();
const startV = vec3();
const up = vec3();
const down = vec3();

const MAX_CLIP_PLANES = 5;
const clipPlanes: Vec3[] = [vec3(), vec3(), vec3(), vec3(), vec3()];

/** Thresholds from the reference implementation, converted to metres. */
const INTO_EPSILON = 0.1 * U;
const NUDGE = 1 * U;
const GROUND_PROBE = 0.25 * U;
const KICKOFF_SPEED = 10 * U;
const MIN_STEP_EVENT = 2 * U;

export function playerMins(): Vec3 {
  return mins;
}

/** Hull maxs for the given stance. The returned vector is shared scratch. */
export function playerMaxs(ducked: boolean): Vec3 {
  maxs.y = ducked ? PLAYER_DUCK_HEIGHT : PLAYER_HEIGHT;
  return maxs;
}

/** Remove the component of `v` going into the plane (slightly over-corrected). */
function clipVelocity(v: Vec3, normal: Vec3, out: Vec3, overbounce: number): void {
  let backoff = vdot(v, normal);
  if (backoff < 0) backoff *= overbounce;
  else backoff /= overbounce;
  out.x = v.x - normal.x * backoff;
  out.y = v.y - normal.y * backoff;
  out.z = v.z - normal.z * backoff;
}

function friction(ps: PlayerState, dt: number, env: MoveEnv): void {
  const v = ps.velocity;
  // Ignore vertical speed when walking so slopes don't change friction.
  const speed = ps.onGround ? Math.hypot(v.x, v.z) : Math.hypot(v.x, v.y, v.z);
  if (speed < 1 * U) {
    v.x = 0;
    v.z = 0;
    return;
  }
  let drop = 0;
  if (ps.onGround && ps.knockbackTime <= 0) {
    const control = speed < STOP_SPEED ? STOP_SPEED : speed;
    drop += control * env.tuning.groundFriction * dt;
  }
  let newspeed = speed - drop;
  if (newspeed < 0) newspeed = 0;
  newspeed /= speed;
  v.x *= newspeed;
  v.y *= newspeed;
  v.z *= newspeed;
}

/**
 * The heart of the movement feel: add speed along wishdir, but only up to
 * wishspeed *as measured along wishdir*. Turning the wish direction away from
 * the current velocity leaves headroom to keep adding speed, which is where
 * strafe-jump acceleration comes from.
 */
function accelerate(ps: PlayerState, wd: Vec3, wishspeed: number, accel: number, dt: number): void {
  const currentspeed = vdot(ps.velocity, wd);
  const addspeed = wishspeed - currentspeed;
  if (addspeed <= 0) return;
  let accelspeed = accel * dt * wishspeed;
  if (accelspeed > addspeed) accelspeed = addspeed;
  ps.velocity.x += accelspeed * wd.x;
  ps.velocity.y += accelspeed * wd.y;
  ps.velocity.z += accelspeed * wd.z;
}

/** Rotate horizontal velocity towards wishdir without changing speed. */
function airControl(ps: PlayerState, wd: Vec3, strength: number, dt: number): void {
  const v = ps.velocity;
  const zspeed = v.y;
  v.y = 0;
  const speed = vnormalize(v, v);
  const dot = vdot(v, wd);
  if (dot > 0) {
    // Can't change direction while slowing down.
    const k = strength * dot * dot * dt;
    v.x = v.x * speed + wd.x * k;
    v.z = v.z * speed + wd.z * k;
    vnormalize(v, v);
  }
  v.x *= speed;
  v.z *= speed;
  v.y = zspeed;
}

function checkJump(ps: PlayerState, cmd: UserCmd, env: MoveEnv): boolean {
  if (!cmd.jump) {
    ps.jumpHeld = false;
    return false;
  }
  if (ps.jumpHeld && !env.autoHop) return false;
  ps.jumpHeld = true;
  ps.onGround = false;
  ps.groundPlane = false;
  ps.velocity.y = env.tuning.jumpVelocity;
  env.emit({ type: 'jump' });
  return true;
}

function groundTrace(ps: PlayerState, env: MoveEnv, fallSpeed: number): void {
  vcopy(end, ps.origin);
  end.y -= GROUND_PROBE;
  env.col.traceBox(tr, ps.origin, end, mins, maxs, MASK_PLAYER);

  if (tr.allSolid || tr.fraction === 1) {
    ps.onGround = false;
    ps.groundPlane = false;
    return;
  }

  // Being thrown off the ground (knockback, jump pads).
  if (ps.velocity.y > 0 && vdot(ps.velocity, tr.normal) > KICKOFF_SPEED) {
    ps.onGround = false;
    ps.groundPlane = false;
    return;
  }

  vcopy(ps.groundNormal, tr.normal);
  ps.groundPlane = true;

  // Too steep to stand on: we slide down it instead.
  if (tr.normal.y < MIN_WALK_NORMAL) {
    ps.onGround = false;
    return;
  }

  if (!ps.onGround) env.emit({ type: 'land', speed: fallSpeed });
  ps.onGround = true;
}

/** Returns true if the move was blocked by anything. */
function slideMove(ps: PlayerState, dt: number, env: MoveEnv, gravity: boolean): boolean {
  const vel = ps.velocity;
  const org = ps.origin;
  let numplanes = 0;

  if (gravity) {
    vcopy(endVel, vel);
    endVel.y -= env.tuning.gravity * dt;
    // Integrate with the average of start and end velocity (exact for constant acceleration).
    vel.y = (vel.y + endVel.y) * 0.5;
    if (ps.groundPlane) clipVelocity(vel, ps.groundNormal, vel, OVERCLIP);
  } else {
    vcopy(endVel, vel);
  }

  let timeLeft = dt;

  // Never turn against the ground plane...
  if (ps.groundPlane) {
    vcopy(clipPlanes[0], ps.groundNormal);
    numplanes = 1;
  }
  // ...or against the original velocity.
  vnormalize(clipPlanes[numplanes], vel);
  numplanes++;

  let bump = 0;
  for (; bump < 4; bump++) {
    vma(end, org, vel, timeLeft);
    env.col.traceBox(tr, org, end, mins, maxs, MASK_PLAYER);

    if (tr.allSolid) {
      // Trapped in a solid: don't build up falling speed, but allow sideways movement.
      vel.y = 0;
      return true;
    }
    if (tr.fraction > 0) vcopy(org, tr.endpos);
    if (tr.fraction === 1) break;

    timeLeft -= timeLeft * tr.fraction;

    if (numplanes >= MAX_CLIP_PLANES) {
      vset(vel, 0, 0, 0);
      return true;
    }

    // Hitting the same plane again: nudge the velocity out along it. This
    // fixes epsilon issues with non-axial planes.
    let i = 0;
    for (; i < numplanes; i++) {
      if (vdot(tr.normal, clipPlanes[i]) > 0.99) {
        vma(vel, vel, tr.normal, NUDGE);
        break;
      }
    }
    if (i < numplanes) continue;

    vcopy(clipPlanes[numplanes], tr.normal);
    numplanes++;

    // Modify velocity so it parallels all of the clip planes.
    for (i = 0; i < numplanes; i++) {
      const into = vdot(vel, clipPlanes[i]);
      if (into >= INTO_EPSILON) continue; // move doesn't interact with this plane

      clipVelocity(vel, clipPlanes[i], clipVel, OVERCLIP);
      clipVelocity(endVel, clipPlanes[i], endClipVel, OVERCLIP);

      // See if there is a second plane that the new move enters.
      for (let j = 0; j < numplanes; j++) {
        if (j === i) continue;
        if (vdot(clipVel, clipPlanes[j]) >= INTO_EPSILON) continue;

        clipVelocity(clipVel, clipPlanes[j], clipVel, OVERCLIP);
        clipVelocity(endClipVel, clipPlanes[j], endClipVel, OVERCLIP);

        // If it no longer goes back into the first plane, we're done.
        if (vdot(clipVel, clipPlanes[i]) >= 0) continue;

        // Otherwise slide the original velocity along the crease.
        vcross(dir, clipPlanes[i], clipPlanes[j]);
        vnormalize(dir, dir);
        vscale(clipVel, dir, vdot(dir, vel));
        vscale(endClipVel, dir, vdot(dir, endVel));

        // A third plane means we're wedged in a corner: stop dead.
        for (let k = 0; k < numplanes; k++) {
          if (k === i || k === j) continue;
          if (vdot(clipVel, clipPlanes[k]) >= INTO_EPSILON) continue;
          vset(vel, 0, 0, 0);
          return true;
        }
      }

      vcopy(vel, clipVel);
      vcopy(endVel, endClipVel);
      break;
    }
  }

  if (gravity) vcopy(vel, endVel);
  return bump !== 0;
}

/** Slide-move that can also climb steps up to STEP_SIZE high. */
function stepSlideMove(ps: PlayerState, dt: number, env: MoveEnv, gravity: boolean): void {
  const org = ps.origin;
  const vel = ps.velocity;
  vcopy(startO, org);
  vcopy(startV, vel);

  if (!slideMove(ps, dt, env, gravity)) return; // got exactly where we wanted first try
  // Where the plain move ended, to tell afterwards how much stepping lifted us.
  const plainY = org.y;

  vcopy(down, startO);
  down.y -= STEP_SIZE;
  env.col.traceBox(tr, startO, down, mins, maxs, MASK_PLAYER);
  // Never step up while still moving upwards (unless standing on something).
  if (vel.y > 0 && (tr.fraction === 1 || tr.normal.y < MIN_WALK_NORMAL)) return;

  // Test the player position if they were a step height higher.
  vcopy(up, startO);
  up.y += STEP_SIZE;
  env.col.traceBox(tr, startO, up, mins, maxs, MASK_PLAYER);
  if (tr.allSolid) return; // can't step up

  const stepSize = tr.endpos.y - startO.y;
  // Try the move again from up there.
  vcopy(org, tr.endpos);
  vcopy(vel, startV);
  slideMove(ps, dt, env, gravity);

  // Push back down the same amount.
  vcopy(down, org);
  down.y -= stepSize;
  env.col.traceBox(tr, org, down, mins, maxs, MASK_PLAYER);
  if (!tr.allSolid) vcopy(org, tr.endpos);
  if (tr.fraction < 1) clipVelocity(vel, tr.normal, vel, OVERCLIP);

  // Report only the height gained by stepping. Measuring from the start of
  // the tick instead would count a jump's own rise as a "step" whenever the
  // move brushed a wall, and the camera would lag behind every wall-hugging hop.
  const delta = org.y - plainY;
  if (delta > MIN_STEP_EVENT) env.emit({ type: 'step', height: delta });
}

function airMove(ps: PlayerState, cmd: UserCmd, dt: number, env: MoveEnv, wishspeed: number): void {
  const t = env.tuning;
  let accel = t.airAccel;
  let ws = wishspeed;
  const steerable = t.airControl > 0;
  if (steerable) {
    if (vdot(ps.velocity, wishdir) < 0) accel = t.airStopAccel;
    if (cmd.forward === 0 && cmd.right !== 0) {
      // Strafe key only: sharp turning without the speed gain.
      if (ws > t.airStrafeWishSpeed) ws = t.airStrafeWishSpeed;
      accel = t.airStrafeAccel;
    }
  }
  accelerate(ps, wishdir, ws, accel, dt);
  if (steerable && cmd.right === 0 && cmd.forward !== 0 && wishspeed > 0) {
    airControl(ps, wishdir, t.airControl, dt);
  }

  // A ground plane too steep to stand on still deflects us.
  if (ps.groundPlane) clipVelocity(ps.velocity, ps.groundNormal, ps.velocity, OVERCLIP);

  stepSlideMove(ps, dt, env, true);
}

function walkMove(ps: PlayerState, cmd: UserCmd, dt: number, env: MoveEnv, wishspeed: number): void {
  if (checkJump(ps, cmd, env)) {
    airMove(ps, cmd, dt, env, wishspeed);
    return;
  }

  friction(ps, dt, env);

  // Project the movement axes onto the ground plane so slopes don't slow us.
  clipVelocity(fwd, ps.groundNormal, fwd, OVERCLIP);
  clipVelocity(right, ps.groundNormal, right, OVERCLIP);
  vnormalize(fwd, fwd);
  vnormalize(right, right);
  tmp.x = fwd.x * cmd.forward + right.x * cmd.right;
  tmp.y = fwd.y * cmd.forward + right.y * cmd.right;
  tmp.z = fwd.z * cmd.forward + right.z * cmd.right;
  vnormalize(wishdir, tmp);

  let ws = wishspeed;
  if (ps.ducked) ws *= DUCK_SPEED_SCALE;

  const knocked = ps.knockbackTime > 0;
  accelerate(ps, wishdir, ws, knocked ? env.tuning.airAccel : env.tuning.groundAccel, dt);
  if (knocked) ps.velocity.y -= env.tuning.gravity * dt;

  // Slide along the ground plane without losing speed on slopes.
  const v = ps.velocity;
  const speed = Math.hypot(v.x, v.y, v.z);
  clipVelocity(v, ps.groundNormal, v, OVERCLIP);
  vnormalize(v, v);
  vscale(v, v, speed);

  if (v.x === 0 && v.z === 0) return; // standing still

  stepSlideMove(ps, dt, env, false);
}

function updateDuck(ps: PlayerState, cmd: UserCmd, env: MoveEnv): void {
  if (cmd.duck) {
    ps.ducked = true;
  } else if (ps.ducked) {
    // Stand up only if there is room.
    maxs.y = PLAYER_HEIGHT;
    env.col.traceBox(tr, ps.origin, ps.origin, mins, maxs, MASK_PLAYER);
    if (!tr.startSolid) ps.ducked = false;
  }
  maxs.y = ps.ducked ? PLAYER_DUCK_HEIGHT : PLAYER_HEIGHT;
}

function touchJumpPads(ps: PlayerState, env: MoveEnv): void {
  const o = ps.origin;
  let touched = -1;
  for (const pad of env.pads) {
    if (
      o.x + maxs.x < pad.min.x ||
      o.x + mins.x > pad.max.x ||
      o.y + maxs.y < pad.min.y ||
      o.y + mins.y > pad.max.y ||
      o.z + maxs.z < pad.min.z ||
      o.z + mins.z > pad.max.z
    ) {
      continue;
    }
    vcopy(ps.velocity, pad.velocity);
    ps.onGround = false;
    ps.groundPlane = false;
    if (ps.padId !== pad.id) env.emit({ type: 'jumppad', padId: pad.id });
    touched = pad.id;
    break;
  }
  ps.padId = touched;
}

/** Advance the player by one tick. */
export function pmove(ps: PlayerState, cmd: UserCmd, dt: number, env: MoveEnv): void {
  ps.yaw = cmd.yaw;
  ps.pitch = cmd.pitch;
  if (ps.knockbackTime > 0) ps.knockbackTime = Math.max(0, ps.knockbackTime - dt);

  updateDuck(ps, cmd, env);

  // Horizontal wish direction from the view yaw and movement keys.
  angleVectors(cmd.yaw, 0, fwd, right);
  tmp.x = fwd.x * cmd.forward + right.x * cmd.right;
  tmp.y = 0;
  tmp.z = fwd.z * cmd.forward + right.z * cmd.right;
  vnormalize(wishdir, tmp);
  let mag = Math.hypot(cmd.forward, cmd.right);
  if (mag > 1) mag = 1; // diagonals are not faster
  const wishspeed = env.tuning.moveSpeed * mag;

  const fallSpeed = Math.max(0, -ps.velocity.y);
  groundTrace(ps, env, fallSpeed);

  if (ps.onGround) walkMove(ps, cmd, dt, env, wishspeed);
  else {
    if (!cmd.jump) ps.jumpHeld = false;
    airMove(ps, cmd, dt, env, wishspeed);
  }

  groundTrace(ps, env, fallSpeed);
  touchJumpPads(ps, env);
}

/** Launch velocity that lands on `target` after peaking at `apexY`. */
export function jumpPadVelocity(from: Vec3, target: Vec3, apexY: number, out: Vec3, gravity = GRAVITY): Vec3 {
  const top = Math.max(apexY, from.y + 0.1, target.y + 0.1);
  const vy = Math.sqrt(2 * gravity * (top - from.y));
  const tUp = vy / gravity;
  const tDown = Math.sqrt((2 * (top - target.y)) / gravity);
  const t = tUp + tDown;
  out.x = (target.x - from.x) / t;
  out.y = vy;
  out.z = (target.z - from.z) / t;
  return out;
}
