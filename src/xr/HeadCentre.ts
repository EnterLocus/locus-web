import * as THREE from 'three';

/** Read local eye poses before WebXRManager.updateCamera constructs its
 * expanded world-space culling frustum. The array camera itself contains
 * the first eye at this point, so pivoting on it would move the viewer
 * sideways by half the IPD on arrival and in an arc on every snap turn. */
export class HeadCentre {
  readonly position = new THREE.Vector3();
  private readonly orientation = new THREE.Quaternion();
  readonly forward = new THREE.Vector3();
  heading = 0;
  elevation = 0;

  sample(array: THREE.ArrayCamera): boolean {
    const left = array.cameras[0], right = array.cameras[1];
    if (!left) return false;
    this.position.copy(left.position);
    this.orientation.copy(left.quaternion);
    if (right) {
      this.position.lerp(right.position, .5);
      // Canted displays can have a different optical axis for each eye.
      this.orientation.slerp(right.quaternion, .5);
    }
    const v = this.forward.set(0, 0, -1).applyQuaternion(this.orientation);
    const horizontal = Math.hypot(v.x, v.z);
    if (horizontal > .02) this.heading = Math.atan2(-v.x, -v.z);
    this.elevation = Math.atan2(v.y, horizontal);
    return true;
  }
}
