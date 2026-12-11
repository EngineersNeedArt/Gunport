// fighter.js -- an enemy fighter's flight.
//
// It breaks away like a pilot under fire: after sitting in the turret's sights
// for a moment (a random reaction time), or when hit, it turns hard away from
// the line of fire, then carries on. It won't break again for a few seconds.
//
// It banks into its turns like an aircraft: the harder it's turning left or
// right, the further it rolls (up to BANK_MAX), easing in and out at ROLL_RATE.
//
// The fighter flies toward a waypoint at cruising speed, but can only turn so
// fast, so it carves smooth curves instead of zig-zagging. When it gets close to
// a waypoint, or once it has passed close by it, or if it's taking far too long
// to get there (it could otherwise circle a point inside its turning circle for
// ever), it picks the next one. Waypoints alternate between:
//   - loiter points far out (it swings around at a distance), and
//   - strafing runs that pass close by the gun turret, at full throttle.
// Now and then a loiter point is a long way out, almost out of sight, and the
// strafing run always follows it: you watch it turn and come all the way in.
//
// Each one arrives a long way out, invisible, flying in fast: it brightens out
// of the dark as it closes (FADE_RANGE), then throttles back to cruise.
//
// World coordinates match the turret: +x right, +y up, +z straight out from the
// ship (the middle of the turret's reach), with the turret at the origin. The
// model's nose points along its own +z.

const DEG = Math.PI / 180;

const SPEED = 22;				// cruising speed, world units per second
const STRAFE_SPEED = 34;		// throttles up for a strafing run...
const BREAK_SPEED = 28;			// ...and a little when breaking away
const ACCELERATION = 12;		// world units per second², how fast it changes speed
const EXTEND_TIME = 1.5;		// seconds it keeps full throttle after a strafing pass
const TURN_RATE = 70 * DEG;		// radians per second, the tightest it can turn
const ARRIVE_DISTANCE = 6;		// how close counts as reaching a waypoint
const PASS_DISTANCE = 30;		// ...or this close, once it's behind the fighter (flown past)
const WAYPOINT_SLACK = 4;		// seconds over the straight-line flying time before it gives up on one
const HIT_POINTS = 2;			// hits to destroy
const HIT_RADIUS = 2.0;			// hit sphere around the centre (the wing panels reach ~2.2 out)
const FLASH_TIME = 0.12;		// seconds the model flashes white when hit
const FLASH_COLOR = 'rgb(255, 255, 255)';
// Where waypoints go: within this far of straight out from the turret (inside its
// ±70° reach, with a margin), so fighters work the space in front of the ship.
// Turning between waypoints can still carry them out past the edges for a while.
const FIELD_PAN = 55 * DEG;		// left / right
const FIELD_TILT = 45 * DEG;	// up / down
const LOITER_RANGE = [35, 130];	// world units from the turret, min..max
const FAR_CHANCE = 0.3;			// chance a loiter point is far out instead...
const FAR_RANGE = [180, 240];	// ...this far, before a strafing run from the distance
const ARRIVAL_DISTANCE = 450;	// fighters arrive this far out (invisible), then fly in...
const ARRIVAL_SPEED = 50;		// ...this fast...
const ARRIVAL_SLOWDOWN = 230;	// ...until this close, then throttle back to cruise
const FADE_RANGE = [450, 300];	// brightens from black at the first distance to full at the second
const ARRIVAL_ANGLE = 25 * DEG;	// ...heading up to this far off straight at us
const BANK_PER_TURN = 0.85;		// radians of bank per radian/second of left-right turn (full turn ≈ 60°)
const BANK_MAX = 65 * DEG;		// the steepest it banks
const ROLL_RATE = 150 * DEG;	// radians per second it can roll into or out of a bank
const SIGHTS_CONE = Math.cos(5 * DEG);	// "in the sights": within this of the turret's aim
const SIGHTS_RANGE = 100;		// ...and this close (further out, it doesn't notice)
const REACTION = [0.4, 1.0];	// seconds in the sights before it breaks, min..max
const BREAK_TURN = 1.7;			// turn rate multiplier while breaking: a hard pull
const BREAK_TIME = 1.2;			// seconds the hard pull lasts
const BREAK_DISTANCE = 40;		// how far out to the side it heads when it breaks
const BREAK_COOLDOWN = [3, 6];	// seconds after a break before it will break again, min..max

export class Fighter {
	position = [0, 0, 0];
	direction = [0, 0, 1];		// unit vector, the way the nose points
	radius = HIT_RADIUS;
	hitPoints = HIT_POINTS;
	destroyed = false;
	speed = SPEED;				// world units per second, right now
	bank = 0;					// roll about its nose, radians; + = right wing down
	#waypoint = [0, 0, 0];
	#waypointTime = 0;			// seconds left before it gives up on this waypoint
	#strafeNext = false;
	#targetSpeed = SPEED;		// the speed it's throttling toward
	#arriving = true;			// still on its fast run in from the distance
	#rgb = null;				// the model's outline colour as [r, g, b], for fading
	#extend = 0;				// seconds left at full throttle, running on past the turret
	#flash = 0;					// seconds of hit flash left
	#inSights = 0;				// seconds it's been in the turret's sights
	#reaction = between(REACTION);	// ...before it breaks
	#breaking = 0;				// seconds left of a hard break
	#breakCooldown = 0;			// seconds until it may break again
	#lastAim = null;			// the turret's aim last frame (a hit uses it to break)
	#stroke = null;				// the model's normal outline colour

	/**
	 * @param {Model3D} model - drawn at the fighter's position and heading.
	 * @param {number} startHeading - turret pan (radians, + right) to arrive at.
	 * @param {number} startElevation - turret tilt (radians, + up) to arrive at.
	 */
	constructor(model, startHeading = 0, startElevation = 0) {
		this.model = model;
		this.#stroke = model.stroke;
		this.#rgb = parseRGB(model.stroke);
		// Arrive far out, a speck in the distance, flying in toward us (not quite
		// straight at us) before swinging off to its first waypoint.
		this.position = fromAngles(startHeading, startElevation, ARRIVAL_DISTANCE);
		const inward = normalize(this.position.map((v) => -v));
		const sideways = normalize(cross(inward, [Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]));
		const off = Math.random() * ARRIVAL_ANGLE;
		this.direction = normalize(inward.map((v, i) => v * Math.cos(off) + sideways[i] * Math.sin(off)));
		this.#pickWaypoint();
		this.speed = ARRIVAL_SPEED;
		this.#targetSpeed = ARRIVAL_SPEED;
		this.#syncModel();
	}

	/**
	 * @param {number} dt - seconds since the last frame.
	 * @param {number[]} [aim] - unit vector the turret is aiming along, if any.
	 */
	update(dt, aim = null) {
		this.#watchSights(dt, aim);
		const toWaypoint = sub(this.#waypoint, this.position);
		const distance = length(toWaypoint);
		const passed = distance < PASS_DISTANCE && dot(toWaypoint, this.direction) < 0;
		this.#waypointTime -= dt;
		if (distance < ARRIVE_DISTANCE || passed || this.#waypointTime <= 0) {
			this.#pickWaypoint();
		}
		const before = this.direction;
		const turnRate = this.#breaking > 0 ? TURN_RATE * BREAK_TURN : TURN_RATE;
		this.direction = turnToward(this.direction, normalize(sub(this.#waypoint, this.position)), turnRate * dt);
		this.#updateBank(before, dt);
		if (this.#arriving && this.range < ARRIVAL_SLOWDOWN) {
			this.#arriving = false;
			if (this.#targetSpeed === ARRIVAL_SPEED) {
				this.#targetSpeed = SPEED;
			}
		}
		this.#extend = Math.max(0, this.#extend - dt);
		const targetSpeed = this.#extend > 0 ? STRAFE_SPEED : this.#targetSpeed;
		const maxChange = ACCELERATION * dt;
		this.speed += Math.max(-maxChange, Math.min(maxChange, targetSpeed - this.speed));
		for (let i = 0; i < 3; i++) {
			this.position[i] += this.direction[i] * this.speed * dt;
		}
		if (this.#flash > 0) {
			this.#flash -= dt;
			if (this.#flash <= 0) {
				this.model.stroke = this.#stroke;
			}
		}
		this.#syncModel();
	}

	/** Take one hit. Returns true if that destroyed it. */
	hit() {
		if (this.destroyed) {
			return false;
		}
		this.hitPoints -= 1;
		if (this.hitPoints <= 0) {
			this.destroyed = true;
			this.model.stroke = this.#stroke;
			return true;
		}
		this.#flash = FLASH_TIME;
		this.model.stroke = FLASH_COLOR;
		if (this.#lastAim) {
			this.#breakAway(this.#lastAim, true);
		}
		return false;
	}

	// Count time spent in the turret's sights; break once it's been there long enough.
	#watchSights(dt, aim) {
		this.#lastAim = aim;
		this.#breaking = Math.max(0, this.#breaking - dt);
		this.#breakCooldown = Math.max(0, this.#breakCooldown - dt);
		const range = this.range;
		const inSights = aim && range < SIGHTS_RANGE && dot(this.position, aim) >= SIGHTS_CONE * range;
		this.#inSights = inSights ? this.#inSights + dt : 0;
		if (this.#inSights >= this.#reaction) {
			this.#breakAway(aim, false);
		}
	}

	// Turn hard away from the line of fire: head out sideways from the turret's aim,
	// on whichever side it's already on.
	#breakAway(aim, hit) {
		if (this.#breaking > 0 || (!hit && this.#breakCooldown > 0)) {
			return;
		}
		let away = sub(this.position, aim.map((v) => v * dot(this.position, aim)));
		if (length(away) < 1) {
			// Dead centre in the sights: pick a side at random.
			away = cross(aim, [Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]);
		}
		away = normalize(away);
		this.#waypoint = this.position.map((v, i) => v + (away[i] + this.direction[i] * 0.5) * BREAK_DISTANCE);
		this.#startWaypointClock();
		this.#breaking = BREAK_TIME;
		this.#targetSpeed = BREAK_SPEED;
		this.#extend = 0;
		this.#breakCooldown = between(BREAK_COOLDOWN);
		this.#inSights = 0;
		this.#reaction = between(REACTION);
	}

	/** Distance from the turret, in world units. */
	get range() {
		return length(this.position);
	}

	/** World units per second, as a vector. */
	get velocity() {
		return [this.direction[0] * this.speed, this.direction[1] * this.speed, this.direction[2] * this.speed];
	}

	#pickWaypoint() {
		const spread = (limit) => (Math.random() * 2 - 1) * limit;
		if (this.#targetSpeed === STRAFE_SPEED) {
			this.#extend = EXTEND_TIME;	// just finished a strafing pass: run on past at speed
		}
		this.#targetSpeed = this.#strafeNext ? STRAFE_SPEED : SPEED;
		if (this.#strafeNext) {
			// Close pass: aim at a point near the turret, so it flies by at 6-12 units.
			this.#waypoint = fromAngles(spread(FIELD_PAN * 0.8), spread(FIELD_TILT * 0.8), 6 + Math.random() * 6);
			this.#strafeNext = false;
		} else if (Math.random() < FAR_CHANCE) {
			// Far out, well inside the turret's reach so you can follow it, then
			// straight into a strafing run from the distance.
			const distance = FAR_RANGE[0] + Math.random() * (FAR_RANGE[1] - FAR_RANGE[0]);
			this.#waypoint = fromAngles(spread(FIELD_PAN * 0.7), spread(FIELD_TILT * 0.7), distance);
			this.#strafeNext = true;
		} else {
			// Loiter: somewhere out in front of the ship, anywhere from fairly close
			// to far enough to make a small target. Then a strafing run half the time.
			const distance = LOITER_RANGE[0] + Math.random() * (LOITER_RANGE[1] - LOITER_RANGE[0]);
			this.#waypoint = fromAngles(spread(FIELD_PAN), spread(FIELD_TILT), distance);
			this.#strafeNext = Math.random() < 0.5;
		}
		this.#startWaypointClock();
	}

	// Time allowed to reach the new waypoint: the straight-line flight at cruise, plus slack.
	#startWaypointClock() {
		this.#waypointTime = length(sub(this.#waypoint, this.position)) / SPEED + WAYPOINT_SLACK;
	}

	// Bank toward the way it's turning: its left-right turn rate (how fast the nose
	// is swinging across its level right-hand side), scaled, eased in and out.
	#updateBank(before, dt) {
		if (dt <= 0) {
			return;
		}
		const turnRate = dot(sub(this.direction, before), levelRight(this.direction)) / dt;	// + = turning right
		const target = Math.max(-BANK_MAX, Math.min(BANK_MAX, turnRate * BANK_PER_TURN));
		const maxStep = ROLL_RATE * dt;
		this.bank += Math.max(-maxStep, Math.min(maxStep, target - this.bank));
	}

	// Point the model's nose (+z) along `direction`, banked by `bank`.
	//
	// The fighter's attitude is: roll about its nose, then pitch, then heading.
	// Model3D applies its angles the other way round (xRot, then yRot, then zRot
	// about the world's z), so when banked, the same attitude is re-expressed as
	// Model3D's three angles.
	#syncModel() {
		if (this.#flash <= 0 && this.#rgb) {
			// Fade in out of the dark while it's still far off.
			const [far, near] = FADE_RANGE;
			const brightness = Math.max(0, Math.min(1, (far - this.range) / (far - near)));
			this.model.stroke = brightness >= 1 ? this.#stroke
				: `rgb(${this.#rgb.map((c) => Math.round(c * brightness)).join(', ')})`;
		}
		const [dx, dy, dz] = this.direction;
		this.model.x = this.position[0];
		this.model.y = this.position[1];
		this.model.z = this.position[2];
		const pitch = Math.atan2(dy, Math.hypot(dx, dz));
		const heading = Math.atan2(-dx, dz);
		if (this.bank === 0) {
			this.model.xRot = pitch;
			this.model.yRot = heading;
			this.model.zRot = 0;
			return;
		}
		// Rows are the images of the model's x, y and z axes (Phosphor3D's row-vector
		// layout), so this is: roll (+ rolls the right wing down), then pitch,
		// then heading.
		const m = multiply(multiply(rotationZ(this.bank), rotationX(pitch)), rotationY(heading));
		// ...and back out as rotateX(a), rotateY(b), rotateZ(c), which gives
		// [[cb·cc, -cb·sc, sb], [.., .., -sa·cb], [.., .., ca·cb]].
		this.model.xRot = Math.atan2(-m[1][2], m[2][2]);
		this.model.yRot = Math.asin(Math.max(-1, Math.min(1, m[0][2])));
		this.model.zRot = Math.atan2(-m[0][1], m[0][0]);
	}
}

// --- Small vector helpers ---------------------------------------------------

// A point at a turret heading/elevation and distance (heading 0 = +z, 90° = +x).
function fromAngles(heading, elevation, distance) {
	return [
		distance * Math.cos(elevation) * Math.sin(heading),
		distance * Math.sin(elevation),
		distance * Math.cos(elevation) * Math.cos(heading),
	];
}

// [r, g, b] from 'rgb(r, g, b)', or null for any other colour (no fading then).
function parseRGB(color) {
	const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(color ?? '');
	return match ? match.slice(1, 4).map(Number) : null;
}

function between([low, high]) {
	return low + Math.random() * (high - low);
}

// Its right-hand side if it were flying level (world +y up).
function levelRight(forward) {
	const right = cross([0, 1, 0], forward);
	return length(right) > 1e-6 ? normalize(right) : [1, 0, 0];
}

// 3×3 rotations laid out like Phosphor3D's Matrix4 (row vectors: v' = v·M).
function rotationX(a) {
	const c = Math.cos(a), s = Math.sin(a);
	return [[1, 0, 0], [0, c, -s], [0, s, c]];
}

function rotationY(a) {
	const c = Math.cos(a), s = Math.sin(a);
	return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
}

function rotationZ(a) {
	const c = Math.cos(a), s = Math.sin(a);
	return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}

// A·B: A applied first, then B.
function multiply(a, b) {
	return a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
}

function dot(a, b) {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub(a, b) {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function length(v) {
	return Math.hypot(v[0], v[1], v[2]);
}

function normalize(v) {
	const len = length(v) || 1;
	return [v[0] / len, v[1] / len, v[2] / len];
}

// Rotate unit vector `from` toward unit vector `to` by at most `maxAngle` radians.
function turnToward(from, to, maxAngle) {
	const cos = Math.max(-1, Math.min(1, from[0] * to[0] + from[1] * to[1] + from[2] * to[2]));
	const angle = Math.acos(cos);
	if (angle <= maxAngle) {
		return to;
	}
	// The part of `to` at right angles to `from` gives the turning direction.
	let side = [to[0] - from[0] * cos, to[1] - from[1] * cos, to[2] - from[2] * cos];
	if (length(side) < 1e-6) {
		side = Math.abs(from[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];   // dead astern: pick any way round
		const d = side[0] * from[0] + side[1] * from[1] + side[2] * from[2];
		side = [side[0] - from[0] * d, side[1] - from[1] * d, side[2] - from[2] * d];
	}
	side = normalize(side);
	const c = Math.cos(maxAngle);
	const s = Math.sin(maxAngle);
	return normalize([from[0] * c + side[0] * s, from[1] * c + side[1] * s, from[2] * c + side[2] * s]);
}
