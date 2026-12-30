import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

interface ModelViewer3DProps {
  url: string;
  name: string;
}

export function ModelViewer3D({ url, name }: ModelViewer3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [status, setStatus] = useState<string>('Načítám 3D model…');
  const [stats, setStats] = useState<string>('');
  const rootRef = useRef<THREE.Object3D | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const width = el.clientWidth || 360;
    const height = el.clientHeight || 220;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0b0f17');

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.05, 500);
    camera.position.set(2.8, 2.1, 3.2);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;

    scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.35));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(5, 8, 6);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x38bdf8, 0.7);
    rim.position.set(-5, 3, -6);
    scene.add(rim);

    const grid = new THREE.GridHelper(10, 10, 0x334155, 0x1e293b);
    scene.add(grid);

    const loader = new GLTFLoader();
    let disposed = false;
    setStatus('Načítám 3D model…');
    setStats('');

    loader.load(
      url,
      (gltf) => {
        if (disposed) return;
        const model = gltf.scene;
        rootRef.current = model;
        scene.add(model);

        // Compute bounding box & auto-frame camera
        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        const maxDim = Math.max(size.x, size.y, size.z, 0.2);
        const dist = maxDim * 1.9;
        controls.target.copy(center);
        camera.position.set(center.x + dist * 0.7, center.y + dist * 0.55, center.z + dist * 0.9);
        camera.updateProjectionMatrix();
        controls.update();

        let tris = 0;
        let meshes = 0;
        model.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            meshes++;
            const geom = obj.geometry;
            if (geom.index) tris += geom.index.count / 3;
            else if (geom.attributes.position) tris += geom.attributes.position.count / 3;
          }
        });

        setStats(`${meshes} mesh · ~${Math.round(tris).toLocaleString()} tris · ${size.x.toFixed(2)}×${size.y.toFixed(2)}×${size.z.toFixed(2)}`);
        setStatus('');
      },
      undefined,
      (err) => {
        if (disposed) return;
        setStatus(`Chyba načtení: ${err instanceof Error ? err.message : 'neplatný GLB/GLTF'}`);
      },
    );

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const onResize = () => {
      const w = el.clientWidth || 360;
      const h = el.clientHeight || 220;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      controls.dispose();
      renderer.dispose();
      rootRef.current = null;
    };
  }, [url]);

  useEffect(() => {
    const model = rootRef.current;
    if (!model) return;
    model.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if ('wireframe' in m) {
            (m as THREE.MeshStandardMaterial).wireframe = wireframe;
          }
        }
      }
    });
  }, [wireframe]);

  return (
    <div className="card" style={{ padding: 6 }}>
      <div className="row-between" style={{ marginBottom: 4, padding: '0 2px' }}>
        <strong className="mono" style={{ fontSize: 11, color: '#38bdf8' }} title={name}>
          {name}
        </strong>
        <button
          style={{ padding: '2px 7px', fontSize: 10.5 }}
          onClick={() => setWireframe((v) => !v)}
          title="Přepnout drátěný model (wireframe) pro kontrolu topologie"
        >
          {wireframe ? 'Solid' : 'Wire'}
        </button>
      </div>
      <div
        ref={containerRef}
        style={{
          width: '100%',
          height: 220,
          borderRadius: 6,
          overflow: 'hidden',
          border: '1px solid var(--border)',
          background: '#0b0f17',
        }}
      />
      {(status || stats) && (
        <div className="muted mono" style={{ fontSize: 10.5, marginTop: 4, padding: '0 2px' }}>
          {status || stats}
        </div>
      )}
    </div>
  );
}
