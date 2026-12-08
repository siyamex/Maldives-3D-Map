import * as THREE from 'three';

export class Seaplane {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.props = [];

    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35, metalness: 0.15 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xd92638, roughness: 0.4, metalness: 0.1 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.4 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.1, metalness: 0.7 });

    // Fuselage
    const fuse = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.8, 10.5), whiteMat);
    fuse.position.y = 1.4;
    this.group.add(fuse);

    // Nose cone
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.85, 2.2, 8), redMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(0, 1.3, -6.3);
    this.group.add(nose);

    // Cockpit windshield
    const glass = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.7, 1.6), glassMat);
    glass.position.set(0, 2.0, -4.2);
    glass.rotation.x = 0.25;
    this.group.add(glass);

    // High Wing (Twin Otter style)
    const wing = new THREE.Mesh(new THREE.BoxGeometry(16.5, 0.25, 2.2), whiteMat);
    wing.position.set(0, 2.45, -0.8);
    this.group.add(wing);

    const wingTipL = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.27, 2.2), redMat);
    wingTipL.position.set(-7.6, 2.45, -0.8);
    this.group.add(wingTipL);

    const wingTipR = wingTipL.clone();
    wingTipR.position.x = 7.6;
    this.group.add(wingTipR);

    // Tail fin + horizontal stabilizer
    const vStab = new THREE.Mesh(new THREE.BoxGeometry(0.22, 2.5, 1.8), redMat);
    vStab.position.set(0, 3.0, 4.4);
    this.group.add(vStab);

    const hStab = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.18, 1.1), whiteMat);
    hStab.position.set(0, 2.3, 4.5);
    this.group.add(hStab);

    // Twin Pontoon Floats
    for (const sx of [-1.45, 1.45]) {
      const floatMesh = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.55, 8.6), whiteMat);
      floatMesh.position.set(sx, 0.0, -0.6);
      this.group.add(floatMesh);

      const floatRed = new THREE.Mesh(new THREE.BoxGeometry(0.67, 0.18, 8.6), redMat);
      floatRed.position.set(sx, 0.2, -0.6);
      this.group.add(floatRed);

      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.4, 5), darkMat);
      strut.position.set(sx * 0.75, 0.7, -1.2);
      strut.rotation.z = sx > 0 ? 0.35 : -0.35;
      this.group.add(strut);
    }

    // Twin Turboprop Engines & Propellers
    for (const sx of [-3.1, 3.1]) {
      const nac = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.75, 2.4), redMat);
      nac.position.set(sx, 2.25, -1.6);
      this.group.add(nac);

      const propGroup = new THREE.Group();
      propGroup.position.set(sx, 2.25, -2.9);
      const blade1 = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.1, 0.05), darkMat);
      const blade2 = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.16, 0.05), darkMat);
      propGroup.add(blade1, blade2);
      this.group.add(propGroup);
      this.props.push(propGroup);
    }

    this.group.visible = false;
    scene.add(this.group);

    this.position = new THREE.Vector3();
    this.heading = 0;
    this.pitch = 0;
    this.roll = 0;
    this.speed = 65; // ~125 knots default cruise
  }

  setActive(active, startPos, heading = 0) {
    this.group.visible = active;
    if (active && startPos) {
      this.position.copy(startPos);
      this.heading = heading;
      this.pitch = 0;
      this.roll = 0;
      this.speed = 68;
    }
  }

  update(dt, keys) {
    for (const p of this.props) {
      p.rotation.z += dt * 38.0;
    }
    if (!this.group.visible) return;

    // Flight controls
    let targetRoll = 0;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) {
      this.heading += dt * 0.85;
      targetRoll = 0.42;
    }
    if (keys.has('KeyD') || keys.has('ArrowRight')) {
      this.heading -= dt * 0.85;
      targetRoll = -0.42;
    }

    let targetPitch = 0;
    if (keys.has('KeyE') || keys.has('Space')) {
      targetPitch = 0.28;
    }
    if (keys.has('KeyQ') || keys.has('ShiftLeft')) {
      targetPitch = -0.28;
    }

    if (keys.has('KeyW') || keys.has('ArrowUp')) this.speed = Math.min(240, this.speed + 55 * dt);
    if (keys.has('KeyS') || keys.has('ArrowDown')) this.speed = Math.max(25, this.speed - 55 * dt);

    this.roll = THREE.MathUtils.lerp(this.roll, targetRoll, dt * 4.5);
    this.pitch = THREE.MathUtils.lerp(this.pitch, targetPitch, dt * 4.5);

    const fwd = new THREE.Vector3(
      -Math.sin(this.heading) * Math.cos(this.pitch),
      Math.sin(this.pitch),
      -Math.cos(this.heading) * Math.cos(this.pitch)
    );
    this.position.addScaledVector(fwd, this.speed * dt);
    if (this.position.y < 3.5) {
      this.position.y = 3.5; // Skimming on pontoons!
      if (this.pitch < 0) this.pitch = 0;
    }

    this.group.position.copy(this.position);
    this.group.rotation.order = 'YXZ';
    this.group.rotation.set(this.pitch, this.heading, this.roll);

    return fwd;
  }
}
