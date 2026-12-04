import * as THREE from 'three';
import type { PlayerSim } from './sim/PlayerSim';
import { TUNING } from './sim/tuning';
import { playerLookGeo } from './characters';

/**
 * Player visual (v0.3 chibi hero: blue shirt, lanyard, cyan glow outline).
 * Physics/state live in sim/PlayerSim; this reads it each frame and adds
 * squash/stretch, lean, waddle, a stamina/charge ring and ult tints. A see-through
 * silhouette (drawn only where the crowd hides the hero) keeps the player findable.
 */
export class Player {
  readonly mesh = new THREE.Group();
  private lean = new THREE.Group();
  private rig = new THREE.Group();
  private bodyMat: THREE.MeshLambertMaterial;
  private glowMat: THREE.MeshBasicMaterial;
  private xrayMat: THREE.MeshBasicMaterial;
  private ring: THREE.Mesh;
  private ringMat: THREE.MeshBasicMaterial;
  private aim: THREE.Mesh;
  private aimMat: THREE.MeshBasicMaterial;
  private braceA: THREE.Mesh;
  private braceB: THREE.Mesh;
  private braceMatA: THREE.MeshBasicMaterial;
  private braceMatB: THREE.MeshBasicMaterial;
  private squash = 0;
  private squashV = 0;
  private bob = 0;
  private yaw = Math.PI;
  private lastImpact = 0;
  private bodyMesh: THREE.Mesh;
  private glowMesh: THREE.Mesh;
  private skin: 'hero' | 'mage' | 'tech' = 'hero';

  constructor() {
    this.bodyMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const hero = playerLookGeo('hero');
    const body = new THREE.Mesh(hero.geo, this.bodyMat);
    this.bodyMesh = body;
    body.castShadow = true;
    body.renderOrder = 2;
    // Rim glow: inflated back-face shell.
    this.glowMat = new THREE.MeshBasicMaterial({ color: 0x5ad2ff, side: THREE.BackSide, transparent: true, opacity: 0.95 });
    const glow = new THREE.Mesh(hero.shell, this.glowMat);
    this.glowMesh = glow;
    glow.renderOrder = 2;
    // X-ray silhouette: drawn in the opaque pass after the crowd (renderOrder 1)
    // but before the hero body (2), with GreaterDepth — so it only lights up
    // where passengers stand in front of the hero, never over the hero itself.
    const xr = new THREE.CapsuleGeometry(0.28, 0.7, 3, 10);
    xr.translate(0, 0.62, 0);
    this.xrayMat = new THREE.MeshBasicMaterial({
      color: 0x5ad2ff,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthFunc: THREE.GreaterDepth,
    });
    const xray = new THREE.Mesh(xr, this.xrayMat);
    xray.renderOrder = 1;
    this.rig.add(body, glow, xray);
    this.lean.add(this.rig);
    this.mesh.add(this.lean);

    this.ringMat = new THREE.MeshBasicMaterial({ color: 0x4fc3f7, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.44, 32), this.ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.03;
    this.mesh.add(this.ring);

    // Direction chevron on the floor (shows assisted aim).
    const tri = new THREE.Shape();
    tri.moveTo(0, 0.22);
    tri.lineTo(0.12, 0);
    tri.lineTo(-0.12, 0);
    tri.closePath();
    this.aimMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
    this.aim = new THREE.Mesh(new THREE.ShapeGeometry(tri), this.aimMat);
    this.aim.rotation.x = -Math.PI / 2;
    this.aim.position.y = 0.035;
    this.mesh.add(this.aim);

    // Weight buff: two hoops on her body, not a ring on the floor.
    const hoop = (y: number, color: number) => {
      const mat = new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.028, 6, 20), mat);
      mesh.position.y = y;
      mesh.visible = false;
      return { mesh, mat };
    };
    const a = hoop(0.58, 0xce93d8);
    const b = hoop(0.98, 0xf3e5f5);
    this.braceA = a.mesh;
    this.braceMatA = a.mat;
    this.braceB = b.mesh;
    this.braceMatB = b.mat;
    this.rig.add(this.braceA, this.braceB);
  }

  /** Swap player mesh for the selected character. Glow matches the card ring. */
  setSkin(skin: 'hero' | 'mage' | 'tech'): void {
    if (this.skin === skin) return;
    this.skin = skin;
    const look = playerLookGeo(skin);
    this.bodyMesh.geometry = look.geo;
    this.glowMesh.geometry = look.shell;
    const col = skin === 'mage' ? 0xb388ff : skin === 'tech' ? 0xffb03a : 0x5ad2ff;
    this.glowMat.color.setHex(col);
    this.xrayMat.color.setHex(col);
    this.ringMat.color.setHex(skin === 'mage' ? 0xce93d8 : skin === 'tech' ? 0xffb03a : 0x4fc3f7);
  }

  /** Kick squash externally (e.g. angry hit). */
  punch(amount: number): void {
    this.squashV += amount;
  }

  update(p: PlayerSim, alpha: number, dt: number, now: number, time: number): void {
    const b = p.body;
    const x = b.px + (b.x - b.px) * alpha;
    const z = b.pz + (b.z - b.pz) * alpha;
    const speed = Math.hypot(b.vx, b.vz);

    if (b.impact > this.lastImpact + 0.4) this.squashV += Math.min(3, b.impact * 1.2);
    this.lastImpact = b.impact;
    this.squashV += (-260 * this.squash - 16 * this.squashV) * dt;
    this.squash = Math.max(-0.3, Math.min(0.32, this.squash + this.squashV * dt));
    const squeeze = Math.min(0.14, b.pressure * 0.8);
    const charge = p.shoveCharge;
    // Wind up for a shove: crouch + widen.
    const braced = now < p.weightUntil;
    const sy = (1 - this.squash) * (1 - squeeze) * (1 - charge * 0.12) * (braced ? 0.92 : 1);
    const sxz = (1 + this.squash * 0.5) * (1 + squeeze * 0.7) * (1 + charge * 0.1) * (braced ? 1.06 : 1);
    this.rig.scale.set(sxz, sy, sxz);

    this.bob += dt * (4 + speed * 6);
    const bobY = Math.abs(Math.sin(this.bob)) * 0.04 * Math.min(1, speed);
    let wob = 0;
    if (p.stunT > 0) wob = Math.sin(time * 40) * 0.12 * (p.stunT / TUNING.player.stunTime);
    this.mesh.position.set(x, bobY, z);
    // Tier 3 Hurdle hop / Leap arc (body only; ring stays on the floor).
    this.lean.position.y = p.airHeight(now);

    const tgtYaw = Math.atan2(p.faceX, p.faceZ);
    let d = tgtYaw - this.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    this.yaw += d * (1 - Math.exp(-12 * dt));
    const waddle = Math.sin(this.bob) * 0.08 * Math.min(1, speed);
    this.rig.rotation.set(0, this.yaw, waddle);
    const lx = Math.max(-0.3, Math.min(0.3, b.vz * 0.08 + (p.pushing ? p.faceZ * 0.12 : 0)));
    const lz = Math.max(-0.3, Math.min(0.3, -b.vx * 0.08 - (p.pushing ? p.faceX * 0.12 : 0) + wob));
    this.lean.rotation.x += (lx - this.lean.rotation.x) * Math.min(1, dt * 12);
    this.lean.rotation.z += (lz - this.lean.rotation.z) * Math.min(1, dt * 12);

    // Ring: stamina colour, shove charge growth (gold flash when Charged Shove ready!), cooldown dim.
    const st = p.stamina / p.staminaMax;
    const c = this.ringMat.color;
    const rushing = p.isRushing(now);
    const chargeReady = p.mods.hasChargedShove && charge >= 0.85;
    if (p.winded) c.setRGB(0.9, 0.2, 0.2);
    else if (chargeReady) c.setRGB(1, 0.86, 0.12);
    else if (charge > 0) c.setRGB(1, 0.58 - charge * 0.25, 0.1);
    else if (rushing) c.setRGB(1, 0.65, 0.15);
    else if (p.isSensing(now)) c.setRGB(0.3, 1, 0.85);
    else if (this.skin === 'mage') c.setRGB(0.81, 0.58, 0.98); // violet marker
    else if (this.skin === 'tech') c.setRGB(0.22, 0.95, 0.58); // cyber green-amber marker
    else c.setRGB(0.3 + (1 - st) * 0.6, 0.76 * st + 0.2, 0.97 * st);
    const ringBase = this.skin === 'mage' ? 1.22 : 1;
    const chargePulse = chargeReady ? 0.15 * Math.sin(time * 28) : 0;
    this.ring.scale.setScalar(ringBase + charge * 0.65 + chargePulse + (rushing ? 0.18 : 0) + (p.isSensing(now) ? Math.sin(time * 8) * 0.08 : 0));
    this.ringMat.opacity = p.shoveCd > 0 ? 0.45 : 0.95;

    // Ult / Rush / Charged tints. Her weight is a buff on her body, after those.
    if (p.isCharging(now)) {
      this.bodyMat.emissive.setRGB(1, 0.45, 0.05);
      this.bodyMat.emissiveIntensity = 0.6 + Math.sin(time * 20) * 0.25;
    } else if (p.isDashing(now) || p.isLeaping(now)) {
      this.bodyMat.emissive.setRGB(0.2, 0.9, 1);
      this.bodyMat.emissiveIntensity = 0.8;
    } else if (chargeReady) {
      this.bodyMat.emissive.setRGB(1, 0.78, 0.1);
      this.bodyMat.emissiveIntensity = 0.48 + Math.sin(time * 24) * 0.18;
    } else if (rushing) {
      this.bodyMat.emissive.setRGB(1, 0.52, 0.1);
      this.bodyMat.emissiveIntensity = 0.35 + Math.sin(time * 16) * 0.12;
    } else if (p.winded) {
      this.bodyMat.emissive.setRGB(0.4, 0, 0);
      this.bodyMat.emissiveIntensity = 0.25 + Math.sin(time * 6) * 0.15;
    } else if (braced) {
      this.bodyMat.emissive.setRGB(0.62, 0.35, 0.95);
      this.bodyMat.emissiveIntensity = 0.45 + Math.sin(time * 5) * 0.12;
    } else {
      this.bodyMat.emissiveIntensity = 0;
    }
    // Glow: breathes gently; matches ult / rush / winded / her weight / character skin.
    const g = this.glowMat.color;
    if (p.isCharging(now)) g.setRGB(1, 0.6, 0.15);
    else if (p.isDashing(now) || p.isLeaping(now)) g.setRGB(0.4, 1, 1);
    else if (chargeReady) g.setRGB(1, 0.88, 0.2);
    else if (rushing) g.setRGB(1, 0.65, 0.18);
    else if (p.winded) g.setRGB(1, 0.3, 0.3);
    else if (braced) g.setRGB(0.86, 0.62, 1);
    else if (this.skin === 'mage') g.setRGB(0.74, 0.54, 1);
    else if (this.skin === 'tech') g.setRGB(1, 0.69, 0.23);
    else g.setRGB(0.35, 0.82, 1);
    this.glowMat.opacity = (this.skin === 'mage' ? 0.96 : 0.88) + 0.12 * Math.sin(time * 4);
    this.xrayMat.color.copy(g);
    const braceOp = braced ? 0.95 : 0;
    for (const mat of [this.braceMatA, this.braceMatB]) {
      mat.opacity += (braceOp - mat.opacity) * Math.min(1, dt * 10);
    }
    const showBrace = this.braceMatA.opacity > 0.04;
    this.braceA.visible = showBrace;
    this.braceB.visible = showBrace;
    this.braceA.rotation.y = time * 2.4;
    this.braceA.rotation.x = 0.5;
    this.braceB.rotation.y = -time * 2.8;
    this.braceB.rotation.z = 0.6;

    // Aim chevron in front of the player while steering.
    const show = p.moving > 0.15 ? 0.55 : 0;
    this.aimMat.opacity += (show - this.aimMat.opacity) * Math.min(1, dt * 10);
    this.aim.position.set(p.aimX * 0.62, 0.035, p.aimZ * 0.62);
    this.aim.rotation.z = Math.atan2(-p.aimX, -p.aimZ);
  }

  /** Simple pose for menus (no sim). */
  idle(x: number, z: number): void {
    this.mesh.position.set(x, 0, z);
  }
}
