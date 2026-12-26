 /*
 * HexGL
 * @author Thibaut 'BKcore' Despoulain <http://bkcore.com>
 * @license This work is licensed under the Creative Commons Attribution-NonCommercial 3.0 Unported License.
 *          To view a copy of this license, visit http://creativecommons.org/licenses/by-nc/3.0/.
 *
 * SnowRush / HexRush integration notes (2026):
 *  - externalInput adds an analog control path for the PC keyboard and phone controller;
 *  - backward now really brakes;
 *  - stats + boost counter feed race telemetry / backend validation.
 * The original HexGL keyboard, touch, Leap and gamepad paths below are kept intact.
 */

var bkcore = bkcore || {};
bkcore.hexgl = bkcore.hexgl || {};

bkcore.hexgl.ShipControls = function(ctx)
{
	var self = this;
	var domElement = ctx.document;

	this.active = true;
	this.destroyed = false;
	this.falling = false;

	this.dom = domElement;
	this.mesh = null;

	this.epsilon = 0.00000001;
	this.zero = new THREE.Vector3(0,0,0);
	this.airResist = 0.02;
	this.airDrift = 0.1;
	this.thrust = 0.02;
	this.airBrake = 0.02;
	this.maxSpeed = 7.0;
	// v6/v7.2 speed model (internal units ×100 = HUD km/h):
	//   normal driving / base thrust: hard-capped at 600 (6.0)
	//   nitro strip: +100 held for 3 s, then gradually decays
	//   charged drift release (v7.2): +100 over the speed carried out of the
	//   corner (no reset to a fixed 700), held for 2 s, then decays
	// `boost` is the temporary surplus on top of base speed; it can never
	// exceed 1.0, so live speed + boost is in [0, 700].
	this.hardSpeedCap = 6.0;
	this.overSpeedCap = 7.0;
	this.boostHold = 0.0;
	this.boostSource = null;
	this.boosterSpeed = this.maxSpeed * 0.2;
	this.boosterDecay = 0.0125;
	this.angularSpeed = 0.005;
	this.airAngularSpeed = 0.0065;
	this.repulsionRatio = 0.5;
	this.repulsionCap = 2.5;
	this.repulsionLerp = 0.1;
	this.collisionSpeedDecrease = 0.8;
	this.collisionSpeedDecreaseCoef = 0.8;
	this.maxShield = 1.0;
	this.shieldDelay = 60;
	this.shieldTiming = 0;
	this.shieldDamage = 0.25;
	this.driftLerp = 0.35;
	this.angularLerp = 0.35;

	this.movement = new THREE.Vector3(0,0,0);
	this.rotation = new THREE.Vector3(0,0,0);
	this.roll = 0.0;
	this.rollAxis = new THREE.Vector3();
	this.drift = 0.0;
	// HexRush drift tuning. The boost is a small reward for holding a clean,
	// steering drift and releasing it before touching a wall.
	this.driftYawBoost = 0.85;
	this.driftSlide = 1.15;
	this.driftSideVelocity = 1.9;
	this.driftDrag = 0.45;
	this.driftChargeRate = 0.02;
	this.driftMinCharge = 0.30;
	this.driftBoostRatio = 0.42;
	this.driftSpeedLoss = 0.03;
	this.driftCharge = 0.0;
	this._wasDrifting = false;
	this.visualYaw = 0.0;
	this.driftAxis = new THREE.Vector3(0,1,0);
	this.speed = 0.0;
	this.speedRatio = 0.0;
	this.boost = 0.0;
	// HexRush v10: 道具造成的临时减速 / 能量护盾帧数（60fps 归一化帧，dt≈1/60s）。
	this.itemSlowFrames = 0;
	this.itemSlowFactor = 1.0;
	this.itemShieldFrames = 0;
	this.shield = 1.0;
	this.angular = 0.0;
	this.externalInput = null;
	this.stats = { topSpeed: 0.0, boostCount: 0, collisions: 0, driftBoosts: 0, jumps: 0 };
	this._collisionActive = false;
	this._inBoostPad = false;
	this.jumpSystem = null; // installed by hexrush-jumps.prepare() on the v5 circuit

	this.currentVelocity = new THREE.Vector3();

	this.quaternion = new THREE.Quaternion();

	this.dummy = new THREE.Object3D();
	this.dummy.useQuaternion = true;

	this.collisionMap = null;
	this.collisionPixelRatio = 1.0;
	this.collisionDetection = false;
	this.collisionPreviousPosition = new THREE.Vector3();

	this.heightMap = null;
	this.heightPixelRatio = 1.0;
	this.heightBias = 0.0;
	this.heightLerp = 0.4;
	this.heightScale = 1.0;

	this.rollAngle = 0.6;
	this.rollLerp = 0.08;
	this.rollDirection = new THREE.Vector3(0,0,1);

	this.gradient = 0.0;
	this.gradientTarget = 0.0;
	this.gradientLerp = 0.05;
	this.gradientScale = 4.0;
	this.gradientVector = new THREE.Vector3(0,0,5);
	this.gradientAxis = new THREE.Vector3(1,0,0);

	this.tilt = 0.0;
	this.tiltTarget = 0.0;
	this.tiltLerp = 0.05;
	this.tiltScale = 4.0;
	this.tiltVector = new THREE.Vector3(5,0,0);
	this.tiltAxis = new THREE.Vector3(0,0,1);

	this.repulsionVLeft = new THREE.Vector3(1,0,0);
	this.repulsionVRight = new THREE.Vector3(-1,0,0);
	this.repulsionVFront = new THREE.Vector3(0,0,1);
	this.repulsionVScale = 4.0;
	this.repulsionAmount = 0.0;
	this.repulsionForce = new THREE.Vector3();

	this.fallVector = new THREE.Vector3(0,-20,0);

	this.resetPos = null;
	this.resetRot = null;

	this.key = {
		forward: false,
		backward: false,
		left: false,
		right: false,
		ltrigger: false,
		rtrigger: false,
		use: false
	};

	this.collision = {
		front: false,
		left: false,
		right: false
	};

	this.touchController = null;
	this.orientationController = null;
	this.gamepadController = null

	if(ctx.controlType == 1 && bkcore.controllers.TouchController.isCompatible())
	{
		this.touchController = new bkcore.controllers.TouchController(
			domElement, ctx.width/2,
			function(state, touch, event){
				if(event.touches.length >= 4)
					window.location.reload(false);
				else if(event.touches.length == 3)
					ctx.restart();
				// touch was on the right-hand side of the screen
				else if (touch.clientX > (ctx.width / 2)) {
					if (event.type === 'touchend')
						self.key.forward = false;
					else
						self.key.forward = true;
				}
			});
	}
	else if(ctx.controlType == 4 && bkcore.controllers.OrientationController.isCompatible())
	{
		this.orientationController = new bkcore.controllers.OrientationController(
			domElement, true,
			function(state, touch, event){
				if(event.touches.length >= 4)
					window.location.reload(false);
				else if(event.touches.length == 3)
					ctx.restart();
				else if(event.touches.length < 1)
					self.key.forward = false;
				else
					self.key.forward = true;
			});
	}
	else if(ctx.controlType == 3 && bkcore.controllers.GamepadController.isCompatible())
	{
		this.gamepadController = new bkcore.controllers.GamepadController(
      function(controller){
        if (controller.select)
          ctx.restart();
        else
          self.key.forward = controller.acceleration > 0;
          self.key.ltrigger = controller.ltrigger > 0;
          self.key.rtrigger = controller.rtrigger > 0;
          self.key.left = controller.lstickx < -0.1;
          self.key.right = controller.lstickx > 0.1;
      });
	}
	else if(ctx.controlType == 2)
	{
		if(Leap == null)
			throw new Error("Unable to reach LeapJS!");

		var leapInfo = this.leapInfo = document.getElementById('leapinfo');
		isServerConnected = false;
		var lb = this.leapBridge = {
			isConnected: true,
			hasHands: false,
			palmNormal: [0, 0, 0]
		};

		function updateInfo()
		{
			if(!isServerConnected)
			{
				leapInfo.innerHTML = 'Waiting for the Leap Motion Controller server...'
				leapInfo.style.display = 'block';
			}
			else if(lb.isConnected && lb.hasHands)
			{
				leapInfo.style.display = 'none';
			}
			else if(!lb.isConnected)
			{
				leapInfo.innerHTML = 'Please connect your Leap Motion Controller.'
				leapInfo.style.display = 'block';
			}
			else if(!lb.hasHands)
			{
				leapInfo.innerHTML = 'Put your hand over the Leap Motion Controller to play.'
				leapInfo.style.display = 'block';
			}
		}
		updateInfo();

		var lc = this.leapController =  new Leap.Controller({enableGestures: false});
		lc.on('connect', function()
		{
			isServerConnected = true;
			updateInfo();
		});
		lc.on('deviceConnected', function()
		{
			lb.isConnected = true;
			updateInfo();
		});
		lc.on('deviceDisconnected', function()
		{
			lb.isConnected = false;
			updateInfo();
		});
		lc.on('frame', function(frame)
		{
			if(!lb.isConnected) return;
		  hand = frame.hands[0];
			if(typeof hand === 'undefined')
			{
				if(lb.hasHands)
				{
					lb.hasHands = false;
					updateInfo();
				}
				lb.palmNormal = [0, 0, 0];
			}
			else
			{
				if(!lb.hasHands)
				{
					lb.hasHands = true;
					updateInfo();
				}
				lb.palmNormal = hand.palmNormal;
			}
		});
		lc.connect();
	}

	function onKeyDown(event)
	{
		switch(event.keyCode)
		{
			case 38: /*up*/	self.key.forward = true; break;

			case 40: /*down*/self.key.backward = true; break;

			case 37: /*left*/self.key.left = true; break;

			case 39: /*right*/self.key.right = true; break;

			case 81: /*Q*/self.key.ltrigger = true; break;
			case 65: /*A*/self.key.ltrigger = true; break;

			case 68: /*D*/self.key.rtrigger = true; break;
			case 69: /*E*/self.key.rtrigger = true; break;
		}
	};

	function onKeyUp(event)
	{
		switch(event.keyCode)
		{
			case 38: /*up*/	self.key.forward = false; break;

			case 40: /*down*/self.key.backward = false; break;

			case 37: /*left*/self.key.left = false; break;

			case 39: /*right*/self.key.right = false; break;

			case 81: /*Q*/self.key.ltrigger = false; break;
			case 65: /*A*/self.key.ltrigger = false; break;

			case 68: /*D*/self.key.rtrigger = false; break;
			case 69: /*E*/self.key.rtrigger = false; break;
		}
	};

	domElement.addEventListener('keydown', onKeyDown, false);
	domElement.addEventListener('keyup', onKeyUp, false);
};

bkcore.hexgl.ShipControls.prototype.control = function(threeMesh)
{
	this.mesh = threeMesh;
	this.mesh.martixAutoUpdate = false;
	this.dummy.position = this.mesh.position;
};

bkcore.hexgl.ShipControls.prototype.reset = function(position, rotation)
{
	this.resetPos = position;
	this.resetRot = rotation;
	this.movement.set(0,0,0);
	this.rotation.copy(rotation);
	this.roll = 0.0;
	this.drift = 0.0;
	this.driftCharge = 0.0;
	this._wasDrifting = false;
	this.visualYaw = 0.0;
	this.speed = 0.0;
	this.speedRatio = 0.0;
	this.boost = 0.0;
	this.boostHold = 0.0;
	this.boostSource = null;
	this.itemSlowFrames = 0;
	this.itemSlowFactor = 1.0;
	this.itemShieldFrames = 0;
	this.shield = this.maxShield;
	this.destroyed = false;
	this.falling = false;
	this.angular = 0.0;
	this.stats = { topSpeed: 0.0, boostCount: 0, collisions: 0, driftBoosts: 0, jumps: 0 };
	this._collisionActive = false;
	this._inBoostPad = false;
	this.gradient = 0.0;
	this.gradientTarget = 0.0;
	// A restart must be a clean slate: leftover wall repulsion / yaw from the
	// previous crashed or boosted run would otherwise deflect the respawn.
	this.repulsionForce.set(0, 0, 0);
	this.repulsionAmount = 0.0;
	this.collision.front = false;
	this.collision.left = false;
	this.collision.right = false;
	this.currentVelocity.set(0, 0, 0);
	this.angular = 0.0;
	this.drift = 0.0;
	this._wasDrifting = false;
	if(this.jumpSystem)
	{
		this.jumpSystem.active = null;
		this.jumpSystem.cooldown = 0;
		this.jumpSystem.assistFrames = 0;
		this.jumpSystem.previous.x = position.x;
		this.jumpSystem.previous.z = position.z;
	}

	this.dummy.position.copy(position);
	this.quaternion.set(rotation.x, rotation.y, rotation.z, 1).normalize();
	this.dummy.quaternion.set(0,0,0,1);
	this.dummy.quaternion.multiplySelf(this.quaternion);

	this.dummy.matrix.setPosition(this.dummy.position);
	this.dummy.matrix.setRotationFromQuaternion(this.dummy.quaternion);

	this.mesh.matrix.identity();
	this.mesh.applyMatrix(this.dummy.matrix);
}

bkcore.hexgl.ShipControls.prototype.terminate = function()
{
	this.destroy();

	if(this.leapController != null)
	{
		this.leapController.disconnect();
		this.leapInfo.style.display = 'none';
	}
}

bkcore.hexgl.ShipControls.prototype.destroy = function()
{
	bkcore.Audio.play('destroyed');
	bkcore.Audio.stop('bg');
	bkcore.Audio.stop('wind');

	this.active = false;
	this.destroyed = true;
	this.collision.front = false;
	this.collision.left = false;
	this.collision.right = false;
}

bkcore.hexgl.ShipControls.prototype.fall = function()
{
	this.active = false;
	this.collision.front = false;
	this.collision.left = false;
	this.collision.right = false;
	this.falling = true;
	_this = this;
	setTimeout(function(){
		_this.destroyed = true;
	}, 1500);
}

bkcore.hexgl.ShipControls.prototype.update = function(dt)
{
	if(this.falling)
	{
		this.mesh.position.addSelf(this.fallVector);
		return;
	}

	// v5 MAGLEAP airborne state machine. While a kicker flight is active the
	// regular ground physics / wall collision / height snap are bypassed and
	// the ship follows the prepared ballistic arc until it settles on the
	// opposite bank. Ground handling below remains the untouched v3/v4 path.
	if(this.jumpSystem && this.updateJumpSystem(dt))
		return;

	// v10 items: timers tick once per physics frame.
	if(this.itemSlowFrames > 0)
		this.itemSlowFrames = Math.max(0, this.itemSlowFrames - dt);
	if(this.itemShieldFrames > 0)
		this.itemShieldFrames = Math.max(0, this.itemShieldFrames - dt);

	this.rotation.y = 0;
	this.movement.set(0,0,0);
	this.drift += (0.0 - this.drift) * this.driftLerp;
	this.angular += (0.0 - this.angular) * this.angularLerp * 0.5;

	var rollAmount = 0.0;
	var angularAmount = 0.0;
	var yawLeap = 0.0;
	var driftingThisFrame = false;

	if(this.leapBridge != null && this.leapBridge.hasHands)
	{
		rollAmount -= this.leapBridge.palmNormal[0] * 3.5 * this.rollAngle;
		yawLeap = -this.leapBridge.palmNormal[2] * 0.6;
	}

	if(this.active)
	{
		if(this.externalInput != null)
		{
			// Analog path used by the SnowRush bridge. steer/airbrake: -1 left .. +1 right,
			// throttle/brake: 0..1. Keeping it inside ShipControls preserves HexGL's original
			// repulsion, height following, drifting and collision behaviour.
			var input = this.externalInput;
			var steer = Math.max(-1, Math.min(1, Number(input.steer) || 0));
			var throttle = Math.max(0, Math.min(1, Number(input.throttle) || 0));
			var brake = Math.max(0, Math.min(1, Number(input.brake) || 0));
			var airbrake = Math.max(-1, Math.min(1, Number(input.airbrake) || 0));
			var drift = Math.max(0, Math.min(1, Number(input.drift) || 0));
			steer = this.landingAssistSteer(steer, dt);

			angularAmount -= steer * this.angularSpeed * dt;
			rollAmount += steer * this.rollAngle;
			if(throttle > 0.02)
				this.speed += this.thrust * throttle * dt;
			else
				this.speed -= this.airResist * dt;
			if(brake > 0.02)
				this.speed -= 0.055 * brake * dt;

			if(Math.abs(airbrake) > 0.02)
			{
				var airAmount = Math.abs(airbrake);
				// Matches the original ltrigger/rtrigger equations, scaled by analog pressure.
				angularAmount -= airbrake * this.airAngularSpeed * dt;
				this.speed -= airAmount * this.airBrake * dt;
				var driftTarget = airbrake < 0 ? this.airDrift : -this.airDrift;
				this.drift += (driftTarget - this.drift) * this.driftLerp;
				this.movement.x += this.speed * this.drift * dt * airAmount;
				if(this.drift > 0.0)
					this.movement.z -= this.speed * this.drift * dt * airAmount;
				else if(this.drift < 0.0)
					this.movement.z += this.speed * this.drift * dt * airAmount;
				rollAmount += airbrake * this.rollAngle * 0.7;
			}

			// HexRush drift: hold drift + steer. The nose rotates faster while the
			// tail steps outward, trading a little speed for a tighter line. A clean
			// drift builds charge; letting go fires a short mini-boost.
			if(drift > 0.05 && this.speed > 0.8 && !this._collisionActive)
			{
				var driftSteer = Math.abs(steer) > 0.08 ? steer : (Math.abs(airbrake) > 0.08 ? airbrake : 0);
				if(driftSteer != 0)
				{
					driftingThisFrame = true;
					angularAmount -= driftSteer * this.angularSpeed * this.driftYawBoost * drift * dt;
					this.speed -= this.airBrake * this.driftDrag * drift * dt;
					// v6: drifting scrubs real speed even while throttle is held. The
					// retained kinetic potential is converted back into a burst only
					// when the drift is released cleanly above driftMinCharge.
					this.speed -= this.driftSpeedLoss * drift * dt;
					// Outward slip: steering right rotates the nose right while inertia
					// carries the tail to the left/outside of the corner. This balances
					// the extra yaw and keeps a held drift controllable on narrow bridges.
					var driftTarget = (driftSteer > 0 ? 1 : -1) * this.airDrift * this.driftSlide;
					this.drift += (driftTarget - this.drift) * this.driftLerp;
					this.movement.x += this.speed * this.drift * dt * this.driftSideVelocity;
					if(this.drift < 0)
						this.movement.z += this.speed * this.drift * dt * 0.55;
					else if(this.drift > 0)
						this.movement.z -= this.speed * this.drift * dt * 0.55;
					rollAmount += driftSteer * this.rollAngle * 0.32;
					this.driftCharge = Math.min(1, this.driftCharge + this.driftChargeRate * drift * dt * (0.35 + 0.65 * Math.abs(driftSteer)));
					this._wasDrifting = true;
				}
			}
		}
		else if(this.touchController != null)
		{
			angularAmount -= this.touchController.stickVector.x/100 * this.angularSpeed * dt;
			rollAmount += this.touchController.stickVector.x/100 * this.rollAngle;
		}
		else if(this.orientationController != null)
		{
			angularAmount += this.orientationController.beta/45 * this.angularSpeed * dt;
			rollAmount -= this.orientationController.beta/45 * this.rollAngle;
		}
		else if(this.gamepadController != null && this.gamepadController.updateAvailable())
		{
			angularAmount -= this.gamepadController.lstickx * this.angularSpeed * dt;
			rollAmount += this.gamepadController.lstickx * this.rollAngle;
		}
		else if(this.leapBridge != null && this.leapBridge.hasHands)
		{
			angularAmount += this.leapBridge.palmNormal[0] * 2 * this.angularSpeed * dt;
			this.speed += Math.max(0.0, (0.5 + this.leapBridge.palmNormal[2])) * 3 * this.thrust * dt;
		}
		else
		{
			if(this.key.left)
			{
				angularAmount += this.angularSpeed * dt;
				rollAmount -= this.rollAngle;
			}
			if(this.key.right)
			{
				angularAmount -= this.angularSpeed * dt;
				rollAmount += this.rollAngle;
			}
		}

		if(this.externalInput == null && this.key.forward)
			this.speed += this.thrust * dt;
		else if(this.externalInput == null)
			this.speed -= this.airResist * dt + (this.key.backward ? 0.055 * dt : 0);
		if(this.externalInput == null && this.key.ltrigger)
		{
			if(this.key.left)
				angularAmount += this.airAngularSpeed * dt;
			else
				angularAmount += this.airAngularSpeed * 0.5 * dt;
			this.speed -= this.airBrake * dt;
			this.drift += (this.airDrift - this.drift) * this.driftLerp;
			this.movement.x += this.speed * this.drift * dt;
			if(this.drift > 0.0)
				this.movement.z -= this.speed * this.drift * dt;
			rollAmount -= this.rollAngle * 0.7;
		}
		if(this.externalInput == null && this.key.rtrigger)
		{
			if(this.key.right)
				angularAmount -= this.airAngularSpeed * dt;
			else
				angularAmount -= this.airAngularSpeed * 0.5 * dt;
			this.speed -= this.airBrake * dt;
			this.drift += (-this.airDrift - this.drift) * this.driftLerp;
			this.movement.x += this.speed * this.drift * dt;
			if(this.drift < 0.0)
				this.movement.z += this.speed * this.drift * dt;
			rollAmount += this.rollAngle * 0.7;
		}
	}

	// Release reward / cancellation is evaluated once per physics frame.
	if(this._wasDrifting && !driftingThisFrame)
	{
		if(this.active && this.driftCharge >= this.driftMinCharge && !this._collisionActive)
		{
			// v7.2: the release reward is "current speed + 100", not a fixed
			// 700. The base speed is left exactly where the drift left it and
			// the +100 is the same 1.0 overdrive surge used by nitro strips,
			// held for 120 frames (2 s) and then bled off by boosterCheck().
			// Because base speed is hard-capped at 6.0, live speed after the
			// release is `previous live speed + 1.0` capped at overSpeedCap
			// (700); a concurrent nitro +100 never stacks into +200.
			this.stats.lastDriftBaseSpeed = this.speed;
			this.applyOverBoost(1.0, 120, 'drift');
			this.stats.driftBoosts = (this.stats.driftBoosts || 0) + 1;
			if(typeof bkcore.Audio !== 'undefined' && bkcore.Audio) bkcore.Audio.play('boost');
		}
		this.driftCharge = 0.0;
		this._wasDrifting = false;
	}

	this.angular += (angularAmount - this.angular) * this.angularLerp;
	this.rotation.y = this.angular;

	this.speed = Math.max(0.0, Math.min(this.speed, this.maxSpeed, this.hardSpeedCap));
	this.speedRatio = this.speed / this.maxSpeed;
	var itemSlowMul = this.itemSlowFrames > 0 ? Math.max(0.1, Math.min(1.0, this.itemSlowFactor)) : 1.0;
	this.movement.z += this.speed * itemSlowMul * dt;

	if(this.repulsionForce.isZero())
	{
		this.repulsionForce.set(0,0,0);
	}
	else
	{
		if(this.repulsionForce.z != 0.0) this.movement.z = 0;
		this.movement.addSelf(this.repulsionForce);
		this.repulsionForce.lerpSelf(this.zero, dt > 1.5 ? this.repulsionLerp*2 : this.repulsionLerp);
	}

	this.collisionPreviousPosition.copy(this.dummy.position);

	this.boosterCheck(dt);
	var liveSpeed = this.speed + this.boost;
	if(liveSpeed > this.stats.topSpeed) this.stats.topSpeed = liveSpeed;

	//this.movement.multiplyScalar(dt);
	//this.rotation.multiplyScalar(dt);

	this.dummy.translateX(this.movement.x);
	this.dummy.translateZ(this.movement.z);


	this.heightCheck(dt);
	this.dummy.translateY(this.movement.y);

	this.currentVelocity.copy(this.dummy.position).subSelf(this.collisionPreviousPosition);

	this.collisionCheck(dt);

	this.quaternion.set(this.rotation.x, this.rotation.y, this.rotation.z, 1).normalize();
	this.dummy.quaternion.multiplySelf(this.quaternion);

	this.dummy.matrix.setPosition(this.dummy.position);
	this.dummy.matrix.setRotationFromQuaternion(this.dummy.quaternion);

	if(this.shield <= 0.0)
	{
		this.shield = 0.0;
		this.destroy();
	}

	if(this.mesh != null)
	{
		this.mesh.matrix.identity();

		// Gradient (Mesh only, no dummy physics impact)
		var gradientDelta = (this.gradientTarget - (yawLeap + this.gradient)) * this.gradientLerp;
		if(Math.abs(gradientDelta) > this.epsilon) this.gradient += gradientDelta;
		if(Math.abs(this.gradient) > this.epsilon)
		{
			this.gradientAxis.set(1,0,0);
			this.mesh.matrix.rotateByAxis(this.gradientAxis, this.gradient);
		}

		// Tilting (Idem)
		var tiltDelta = (this.tiltTarget - this.tilt) * this.tiltLerp;
		if(Math.abs(tiltDelta) > this.epsilon) this.tilt += tiltDelta;
		if(Math.abs(this.tilt) > this.epsilon)
		{
			this.tiltAxis.set(0,0,1);
			this.mesh.matrix.rotateByAxis(this.tiltAxis, this.tilt);
		}

		// Rolling (Idem)
		var rollDelta = (rollAmount - this.roll) * this.rollLerp;
		if(Math.abs(rollDelta) > this.epsilon) this.roll += rollDelta;
		if(Math.abs(this.roll) > this.epsilon)
		{
			this.rollAxis.copy(this.rollDirection);
			this.mesh.matrix.rotateByAxis(this.rollAxis, this.roll);
		}

		// Cosmetic slip angle only: the collision body keeps following the true
		// velocity, while the visible nose points further into the corner.
		var visualYawTarget = this._wasDrifting ? -this.drift * 1.15 : 0.0;
		this.visualYaw += (visualYawTarget - this.visualYaw) * this.driftLerp;
		if(Math.abs(this.visualYaw) > this.epsilon)
			this.mesh.matrix.rotateByAxis(this.driftAxis, this.visualYaw);

		this.mesh.applyMatrix(this.dummy.matrix);
		this.mesh.updateMatrixWorld(true);
	}

	//Update listener position
	bkcore.Audio.setListenerPos(this.movement);
	bkcore.Audio.setListenerVelocity(this.currentVelocity);

	if(this.jumpSystem)
	{
		this.jumpSystem.previous.x = this.dummy.position.x;
		this.jumpSystem.previous.z = this.dummy.position.z;
	}
};

/**
 * v6 temporary overdrive. `amount` is the extra speed above normal (max 1.0 =
 * +100 HUD km/h); `holdFrames` is the plateau duration in 60 Hz game frames.
 * A stronger/longer source upgrades the active surge; weaker ones never clip it.
 */
bkcore.hexgl.ShipControls.prototype.applyOverBoost = function(amount, holdFrames, source)
{
	amount = Math.max(0.0, Math.min(1.0, amount));
	holdFrames = Math.max(0, holdFrames);
	if(this.boostHold > 0 && this.boost > amount)
	{
		this.boostHold = Math.max(this.boostHold, holdFrames);
		return;
	}
	this.boost = Math.max(this.boost, amount);
	this.boostHold = Math.max(this.boostHold, holdFrames);
	this.boostSource = source || this.boostSource;
};

/**
 * v6 post-jump guardian: magnetic route-follow steering for a short window
 * after touchdown. Manual steering (|steer| >= 0.15) cancels it immediately.
 * Returns the effective steer value for this frame.
 */
bkcore.hexgl.ShipControls.prototype.landingAssistSteer = function(steer, dt)
{
	var js = this.jumpSystem;
	if(!js || js.assistFrames <= 0) return steer;
	if(Math.abs(steer) >= 0.15){ js.assistFrames = 0; return steer; }
	if(!js.route || js.route.length < 3) return steer;
	js.assistFrames = Math.max(0.0, js.assistFrames - dt);
	var route = js.route, N = route.length - 1, pos = this.dummy.position;
	// March the nearest-centreline index forward along the ordered loop.
	for(var guard = 0; guard < 4; guard++)
	{
		var cur = route[js.routeIndex % N], nxt = route[(js.routeIndex + 1) % N];
		var dc = (cur[0]-pos.x)*(cur[0]-pos.x) + (cur[1]-pos.z)*(cur[1]-pos.z);
		var dn = (nxt[0]-pos.x)*(nxt[0]-pos.x) + (nxt[1]-pos.z)*(nxt[1]-pos.z);
		if(dn < dc) js.routeIndex = (js.routeIndex + 1) % N; else break;
	}
	// Aim two ordered samples ahead for a calm smooth arc.
	var look = route[(js.routeIndex + 2) % N];
	var desired = Math.atan2(look[0] - pos.x, look[1] - pos.z);
	var q = this.dummy.quaternion;
	var fx = 2.0 * (q.x * q.z + q.w * q.y);
	var fz = 1.0 - 2.0 * (q.x * q.x + q.y * q.y);
	var current = Math.atan2(fx, fz);
	var error = desired - current;
	while(error > Math.PI) error -= Math.PI * 2;
	while(error < -Math.PI) error += Math.PI * 2;
	// steer > 0 turns towards local/world -X; a positive yaw error needs -steer.
	return Math.max(-1.0, Math.min(1.0, -error * 1.85));
};

/**
 * v5/v6 HexRush MAGLEAP ground trigger + flight integrator.
 * Returns true when the caller must skip the regular ground update this frame.
 */
bkcore.hexgl.ShipControls.prototype.updateJumpSystem = function(dt)
{
	var js = this.jumpSystem;
	if(!js) return false;
	if(js.cooldown > 0) js.cooldown = Math.max(0, js.cooldown - dt);
	if(js.active)
	{
		this.flyJumpFrame(dt);
		return true;
	}
	if(!this.active || this.falling || js.cooldown > 0) return false;

	var cfg = js.config;
	var liveSpeed = this.speed + this.boost;
	if(liveSpeed < cfg.minLaunchSpeed) return false;
	var pos = this.dummy.position;
	for(var i = 0; i < js.ramps.length; i++)
	{
		var r = js.ramps[i];
		var dx = pos.x - r.lip.x, dz = pos.z - r.lip.z;
		var along = dx * r.dir.x + dz * r.dir.z;
		var lateral = dx * r.right.x + dz * r.right.z;
		if(Math.abs(lateral) > r.halfWidth + 1.25) continue;
		var pdx = js.previous.x - r.lip.x, pdz = js.previous.z - r.lip.z;
		var prevAlong = pdx * r.dir.x + pdz * r.dir.z;
		// Capture window extends 12.5 units behind the lip: ShipControls runs
		// one frame ahead of collision sampling, so this hands off cleanly at
		// every frame rate and never lets the rounded map edge clip the ship.
		var nearLip = along >= -12.5 && along <= 7.0;
		var crossedLip = prevAlong < -12.5 && along > -12.5 && along <= 24.0;
		if(nearLip || crossedLip)
		{
			this.launchJump(r, liveSpeed);
			this.flyJumpFrame(0);
			return true;
		}
	}
	return false;
}

bkcore.hexgl.ShipControls.prototype.launchJump = function(r, liveSpeed)
{
	var js = this.jumpSystem, cfg = js.config;
	var dx = r.target.x - r.lip.x, dz = r.target.z - r.lip.z;
	var distance = Math.sqrt(dx * dx + dz * dz);
	var duration = r.flightFrames;
	var horizontalSpeed = r.flightSpeed;
	var startY = r.launchDeckY + 5.0; // meshHeightAt + ShipControls hover bias (4 + 1)
	var endY = r.targetDeck + 5.0;
	js.active = {
		ramp: r, elapsed: 0, duration: duration, distance: distance,
		horizontalSpeed: horizontalSpeed, launchSpeed: liveSpeed,
		start: { x: r.lip.x, y: startY, z: r.lip.z },
		end: { x: r.target.x, y: endY, z: r.target.z },
		cp1: r.cp1, cp2: r.cp2, landingDir: r.landingDir, pathLength: r.pathLength,
		arc: r.arc
	};
	// Clear ground-only motion and any stored boost/drift reward before takeoff.
	this.speed = horizontalSpeed;
	this.boost = 0.0;
	this.boostHold = 0.0;
	this.boostSource = null;
	this.speedRatio = Math.min(1.0, this.speed / this.maxSpeed);
	this.angular = 0.0;
	this.rotation.y = 0.0;
	this.drift = 0.0;
	this._wasDrifting = false;
	this.driftCharge = 0.0;
	this.visualYaw = 0.0;
	this._collisionActive = false;
	this.collision.front = this.collision.left = this.collision.right = false;
	this.dummy.position.set(r.lip.x, startY, r.lip.z);
	this.collisionPreviousPosition.copy(this.dummy.position);
	this.currentVelocity.set(0,0,0);
	this.movement.set(0,0,0);
	this.stats.jumps = (this.stats.jumps || 0) + 1;
	if(typeof bkcore.Audio !== 'undefined' && bkcore.Audio) bkcore.Audio.play('boost');
};

bkcore.hexgl.ShipControls.prototype.flyJumpFrame = function(dt)
{
	var js = this.jumpSystem;
	var j = js.active;
	if(!j) return;
	j.elapsed += dt;
	var u = Math.max(0, Math.min(1, j.elapsed / j.duration));
	var px = this.dummy.position.x, py = this.dummy.position.y, pz = this.dummy.position.z;
	// Tangent-aware cubic Bézier plan path: takes off along the kicker heading
	// and rolls out exactly along the destination carriageway direction.
	var sv = 1.0 - u;
	var x = sv*sv*sv*j.start.x + 3*sv*sv*u*j.cp1.x + 3*sv*u*u*j.cp2.x + u*u*u*j.end.x;
	var z = sv*sv*sv*j.start.z + 3*sv*sv*u*j.cp1.z + 3*sv*u*u*j.cp2.z + u*u*u*j.end.z;
	var dxdu = 3*sv*sv*(j.cp1.x-j.start.x) + 6*sv*u*(j.cp2.x-j.cp1.x) + 3*u*u*(j.end.x-j.cp2.x);
	var dzdu = 3*sv*sv*(j.cp1.z-j.start.z) + 6*sv*u*(j.cp2.z-j.cp1.z) + 3*u*u*(j.end.z-j.cp2.z);
	var yaw = Math.atan2(dxdu, dzdu);
	var y = j.start.y + (j.end.y - j.start.y) * u + 4.0 * j.arc * u * (1.0 - u);
	this.dummy.position.set(x, y, z);
	this.dummy.quaternion.set(0, Math.sin(yaw * 0.5), 0, Math.cos(yaw * 0.5));
	this.movement.set(x - px, y - py, z - pz);
	this.currentVelocity.copy(this.movement);
	this.speed = j.horizontalSpeed;
	this.boost = 0.0;
	this.speedRatio = Math.min(1.0, this.speed / this.maxSpeed);
	if(this.speed > this.stats.topSpeed) this.stats.topSpeed = this.speed;

	// Cosmetic-only airframe attitude: bank with optional steering input and
	// pitch along the derivative of the altitude arc.
	var steer = 0.0;
	if(this.externalInput) steer = Math.max(-1, Math.min(1, Number(this.externalInput.steer) || 0));
	else if(this.key && this.key.left) steer = -1.0;
	else if(this.key && this.key.right) steer = 1.0;
	var rollAmount = steer * this.rollAngle * 0.46;
	this.roll += (rollAmount - this.roll) * this.rollLerp;
	var dydu = (j.end.y - j.start.y) + 4.0 * j.arc * (1.0 - 2.0 * u);
	this.gradientTarget = -Math.atan2(dydu, Math.sqrt(dxdu*dxdu + dzdu*dzdu)) * 2.1;
	this.gradient += (this.gradientTarget - this.gradient) * Math.min(1.0, this.gradientLerp * 1.45 * Math.max(0.25, dt));
	this.visualYaw += (0.0 - this.visualYaw) * this.driftLerp;
	this.angular = 0.0;
	this.rotation.y = 0.0;

	this.quaternion.set(this.rotation.x, this.rotation.y, this.rotation.z, 1).normalize();
	this.dummy.matrix.setPosition(this.dummy.position);
	this.dummy.matrix.setRotationFromQuaternion(this.dummy.quaternion);
	if(this.mesh != null)
	{
		this.mesh.matrix.identity();
		if(Math.abs(this.gradient) > this.epsilon)
		{
			this.gradientAxis.set(1,0,0);
			this.mesh.matrix.rotateByAxis(this.gradientAxis, this.gradient);
		}
		if(Math.abs(this.roll) > this.epsilon)
		{
			this.rollAxis.copy(this.rollDirection);
			this.mesh.matrix.rotateByAxis(this.rollAxis, this.roll);
		}
		if(Math.abs(this.visualYaw) > this.epsilon)
			this.mesh.matrix.rotateByAxis(this.driftAxis, this.visualYaw);
		this.mesh.applyMatrix(this.dummy.matrix);
		this.mesh.updateMatrixWorld(true);
	}
	if(typeof bkcore.Audio !== 'undefined' && bkcore.Audio)
	{
		bkcore.Audio.setListenerPos(this.movement);
		bkcore.Audio.setListenerVelocity(this.currentVelocity);
	}
	if(u >= 1.0)
	{
		// Touchdown: weld to the landing deck and hand control back to normal
		// ground physics on the next frame. No wall check is skipped on landing
		// because the target is ordinary widened roadway and cooldown is active.
		this.speed = Math.min(this.maxSpeed, j.horizontalSpeed);
		this.boost = 0.0;
		this.boostHold = 0.0;
		this.boostSource = null;
		this.drift = 0.0;
		this._wasDrifting = false;
		this.driftCharge = 0.0;
		this._collisionActive = false;
		this.collisionPreviousPosition.copy(this.dummy.position);
		js.active = null;
		js.cooldown = 26;
		// Two seconds of gentle route-follow assistance after touchdown. The
		// ship already lands along the carriageway tangent; this keeps it on
		// that carriageway through the immediate bend unless the pilot steers
		// deliberately (|steer| >= 0.15), which immediately cancels the assist.
		js.assistFrames = 120;
		js.routeIndex = j.landingDir.index;
		js.previous.x = this.dummy.position.x;
		js.previous.z = this.dummy.position.z;
	}
};

bkcore.hexgl.ShipControls.prototype.teleport = function(pos, quat)
{
	this.quaternion.copy(quat);
	this.dummy.quaternion.copy(this.quaternion);

	this.dummy.position.copy(pos);
	this.dummy.matrix.setPosition(this.dummy.position);

	//console.log(pos.x, pos.y, pos.z);

	this.dummy.matrix.setRotationFromQuaternion(this.dummy.quaternion);

	if(this.mesh != null)
	{
		this.mesh.matrix.identity();

		// Gradient (Mesh only, no dummy physics impact)
		var gradientDelta = (this.gradientTarget - this.gradient) * this.gradientLerp;
		if(Math.abs(gradientDelta) > this.epsilon) this.gradient += gradientDelta;
		if(Math.abs(this.gradient) > this.epsilon)
		{
			this.gradientAxis.set(1,0,0);
			this.mesh.matrix.rotateByAxis(this.gradientAxis, this.gradient);
		}

		// Tilting (Idem)
		var tiltDelta = (this.tiltTarget - this.tilt) * this.tiltLerp;
		if(Math.abs(tiltDelta) > this.epsilon) this.tilt += tiltDelta;
		if(Math.abs(this.tilt) > this.epsilon)
		{
			this.tiltAxis.set(0,0,1);
			this.mesh.matrix.rotateByAxis(this.tiltAxis, this.tilt);
		}

		this.mesh.applyMatrix(this.dummy.matrix);
		this.mesh.updateMatrixWorld(true);
	}
}

bkcore.hexgl.ShipControls.prototype.boosterCheck = function(dt)
{
	if(!this.collisionMap || !this.collisionMap.loaded)
		return false;

	// v6: plateau first (nitro pad 180f=3s, drift release 120f=2s), then a
	// smooth linear bleed back to normal speed.
	if(this.boostHold > 0){
		this.boostHold = Math.max(0.0, this.boostHold - dt);
	} else if(this.boost > 0){
		this.boost -= this.boosterDecay * dt;
		if(this.boost <= 0){
			this.boost = 0.0;
			this.boostSource = null;
			bkcore.Audio.stop('boost');
		}
	}

	var x = Math.round(this.collisionMap.pixels.width/2 + this.dummy.position.x * this.collisionPixelRatio);
	var z = Math.round(this.collisionMap.pixels.height/2 + this.dummy.position.z * this.collisionPixelRatio);
	var pos = new THREE.Vector3(x, 0, z);

	var color = this.collisionMap.getPixel(x, z);

	if(color.r == 255 && color.g < 127 && color.b < 127) {
		if(!this._inBoostPad) this.stats.boostCount++;
		this._inBoostPad = true;
		bkcore.Audio.play('boost');
		// +100 km/h on top of ordinary speed for 3 seconds, then gradual decay.
		this.applyOverBoost(1.0, 180, 'boost-pad');
	} else {
		this._inBoostPad = false;
	}

	// Absolute live-speed ceiling: normal 600 + at most 100 temporary surge.
	this.boost = Math.min(this.boost, 1.0, Math.max(0.0, this.overSpeedCap - this.speed));

	this.movement.z += this.boost * dt;
}

bkcore.hexgl.ShipControls.prototype.collisionCheck = function(dt)
{
	if(!this.collisionDetection || !this.collisionMap || !this.collisionMap.loaded)
		return false;

	if(this.shieldDelay > 0)
		this.shieldDelay -= dt;

	this.collision.left = false;
	this.collision.right = false;
	this.collision.front = false;

	var x = Math.round(this.collisionMap.pixels.width/2 + this.dummy.position.x * this.collisionPixelRatio);
	var z = Math.round(this.collisionMap.pixels.height/2 + this.dummy.position.z * this.collisionPixelRatio);
	var pos = new THREE.Vector3(x, 0, z);

	//console.log({c: this.collisionMap.getPixel(414, 670), d: this.dummy.position, x: x, y: y, p: this.collisionMap.getPixel(x, y)})

	var collision = this.collisionMap.getPixelBilinear(x, z);

	if(collision.r < 255)
	{
		bkcore.Audio.play('crash');

		// Shield (v10 energy shield absorbs wall damage while active)
		if(this.itemShieldFrames > 0)
		{
			// 道具护盾持续期间抵挡撞墙造成的护盾损耗，视觉由 hexrush-items 气泡表现。
		}
		else
		{
			var sr = (this.getRealSpeed() / this.maxSpeed);
			this.shield -= sr * sr * 0.8 * this.shieldDamage;
		}

		// Repulsion
		this.repulsionVLeft.set(1,0,0);
		this.repulsionVRight.set(-1,0,0);
		this.dummy.matrix.rotateAxis(this.repulsionVLeft);
		this.dummy.matrix.rotateAxis(this.repulsionVRight);
		this.repulsionVLeft.multiplyScalar(this.repulsionVScale);
		this.repulsionVRight.multiplyScalar(this.repulsionVScale);

		var lPos = this.repulsionVLeft.addSelf(pos);
		var rPos = this.repulsionVRight.addSelf(pos);
		var lCol = this.collisionMap.getPixel(Math.round(lPos.x), Math.round(lPos.z)).r;
		var rCol = this.collisionMap.getPixel(Math.round(rPos.x), Math.round(rPos.z)).r;

		this.repulsionAmount = Math.max(0.8,
			Math.min(this.repulsionCap,
				this.speed * this.repulsionRatio
				)
			);

		if(rCol > lCol)
		{// Repulse right
			this.repulsionForce.x += -this.repulsionAmount;
			this.collision.left = true;
		}
		else if(rCol < lCol)
		{// Repulse left
			this.repulsionForce.x += this.repulsionAmount;
			this.collision.right = true;
		}
		else
		{
			//console.log(collision.r+"  --  "+fCol+"  @  "+lCol+"  /  "+rCol);
			this.repulsionForce.z += -this.repulsionAmount*4;
			this.collision.front = true;
			this.speed = 0;
		}

		// DIRTY GAMEOVER
		if(rCol < 128 && lCol < 128)
		{
			var fCol = this.collisionMap.getPixel(Math.round(pos.x+2), Math.round(pos.z+2)).r;
			if(fCol < 128)
			{
				console.log('GAMEOVER');
				this.fall();
			}
		}

		this.speed *= this.collisionSpeedDecrease;
		this.speed *= (1-this.collisionSpeedDecreaseCoef*(1-collision.r/255));
		this.boost = 0;
		this.boostHold = 0.0;
		this.boostSource = null;
		if(this.jumpSystem) this.jumpSystem.assistFrames = 0;
		this.driftCharge = 0.0;
		this._wasDrifting = false;

		if(!this._collisionActive)
		{
			this.stats.collisions++;
			this._collisionActive = true;
		}
		return true;
	}
	else
	{
		this._collisionActive = false;
		return false;
	}
}

bkcore.hexgl.ShipControls.prototype.heightCheck = function(dt)
{
	if(!this.heightMap || !this.heightMap.loaded)
		return false;

	var x = this.heightMap.pixels.width/2 + this.dummy.position.x * this.heightPixelRatio;
	var z = this.heightMap.pixels.height/2 + this.dummy.position.z * this.heightPixelRatio;
	var height = this.heightMap.getPixelFBilinear(x, z) / this.heightScale + this.heightBias;

	var color = this.heightMap.getPixel(x, z);

	if(height < 16777)
	{
		var delta = (height - this.dummy.position.y);

		if(delta > 0)
		{
			this.movement.y += delta;
		}
		else
		{
			this.movement.y += delta * this.heightLerp;
		}
	}

	// gradient
	this.gradientVector.set(0,0,5);
	this.dummy.matrix.rotateAxis(this.gradientVector);
	this.gradientVector.addSelf(this.dummy.position);

	x = this.heightMap.pixels.width/2 + this.gradientVector.x * this.heightPixelRatio;
	z = this.heightMap.pixels.height/2 + this.gradientVector.z * this.heightPixelRatio;

	var nheight = this.heightMap.getPixelFBilinear(x, z) / this.heightScale + this.heightBias;

	if(nheight < 16777)
		this.gradientTarget = -Math.atan2(nheight-height, 5.0)*this.gradientScale;

	// tilt
	this.tiltVector.set(5,0,0);
	this.dummy.matrix.rotateAxis(this.tiltVector);
	this.tiltVector.addSelf(this.dummy.position);

	x = this.heightMap.pixels.width/2 + this.tiltVector.x * this.heightPixelRatio;
	z = this.heightMap.pixels.height/2 + this.tiltVector.z * this.heightPixelRatio;

	nheight = this.heightMap.getPixelFBilinear(x, z) / this.heightScale + this.heightBias;

	if(nheight >= 16777) // If right project out of bounds, try left projection
	{
		this.tiltVector.subSelf(this.dummy.position).multiplyScalar(-1).addSelf(this.dummy.position);

		x = this.heightMap.pixels.width/2 + this.tiltVector.x * this.heightPixelRatio;
		z = this.heightMap.pixels.height/2 + this.tiltVector.z * this.heightPixelRatio;

		nheight = this.heightMap.getPixelFBilinear(x, z) / this.heightScale + this.heightBias;
	}

	if(nheight < 16777)
		this.tiltTarget = Math.atan2(nheight-height, 5.0)*this.tiltScale;
};

bkcore.hexgl.ShipControls.prototype.getRealSpeed = function(scale)
{
	return Math.round(
		(this.speed+this.boost)
		* (scale == undefined ? 1 : scale)
	);
};

bkcore.hexgl.ShipControls.prototype.getRealSpeedRatio = function()
{
	return Math.min(
		this.maxSpeed,
		this.speed+this.boost
	) / this.maxSpeed;
};

bkcore.hexgl.ShipControls.prototype.getSpeedRatio = function()
{
	return (this.speed+this.boost)/ this.maxSpeed;
};

bkcore.hexgl.ShipControls.prototype.getBoostRatio = function()
{
	return this.boost / this.boosterSpeed;
};

bkcore.hexgl.ShipControls.prototype.isDrifting = function()
{
	return !!this._wasDrifting;
};

bkcore.hexgl.ShipControls.prototype.getDriftChargeRatio = function()
{
	return this._wasDrifting ? this.driftCharge : 0.0;
};

bkcore.hexgl.ShipControls.prototype.getShieldRatio = function()
{
	return this.shield / this.maxShield;
};

bkcore.hexgl.ShipControls.prototype.getShield = function(scale)
{
	return Math.round(
		this.shield
		* (scale == undefined ? 1 : scale)
	);
};

bkcore.hexgl.ShipControls.prototype.getPosition = function()
{
	return this.dummy.position;
}

bkcore.hexgl.ShipControls.prototype.getQuaternion = function()
{
	return this.dummy.quaternion;
}
