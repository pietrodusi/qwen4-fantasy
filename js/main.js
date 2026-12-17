import * as THREE from 'three';

const canvas = document.getElementById('scene-canvas');

function boot() {
  // ES modules cannot load from file:// — show instructions instead of a blank page.
  if (location.protocol === 'file:') {
    document.getElementById('file-warning').hidden = false;
    return;
  }

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  } catch (err) {
    document.getElementById('selftest-result').textContent = `THREE:FAIL webgl ${err.message}`;
    throw err;
  }
  renderer.setClearColor(0x202028, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 6);

  // Placeholder: a bright cube (~15% of viewport height) proving the 3D pipeline works.
  // Replaced by the black hole shader in task 4.
  const cube = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0xff8040 })
  );
  scene.add(cube);

  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === 0 || h === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false); // CSS owns the display size
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  let firstFrame = true;
  function frame(t) {
    requestAnimationFrame(frame);
    cube.rotation.x = t * 0.0004;
    cube.rotation.y = t * 0.0006;
    renderer.render(scene, camera);
    if (firstFrame) {
      firstFrame = false;
      document.getElementById('selftest-result').textContent =
        `THREE:PASS rev=${THREE.REVISION}`;
    }
  }
  requestAnimationFrame(frame);
}

boot();