'use client';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { RoundedBox } from '@react-three/drei';
import { MathUtils, type Group } from 'three';
import { RobotMascot, type RobotState } from './RobotMascot';
import { resolveClip, useRobotStore } from '@/lib/robot-store';

const ORANGE = '#FF6A00', YELLOW = '#FFD000', TEAL = '#00D5C8', WHITE = '#FFFFFF', PINK = '#FF5C93', NAVY = '#17245C';
const EYES: Record<RobotState, string> = { idle: '#5CF4FF', listening: '#6DFF9E', thinking: '#C9A8FF', responding: '#FFE45C', error: '#FF5C7A' };

const Mat = ({ color }: { color: string }) => (
  <meshPhysicalMaterial color={color} emissive={color} emissiveIntensity={0.18} roughness={0.3} clearcoat={1} clearcoatRoughness={0.2} />
);
const Glow = ({ color }: { color: string }) => <meshBasicMaterial color={color} />;

function Ball({ r, color, position }: { r: number; color: string; position?: [number, number, number] }) {
  return <mesh position={position}><sphereGeometry args={[r, 24, 18]} /><Mat color={color} /></mesh>;
}

function Arm({ side, shoulder, elbow, thumb }: { side: 1 | -1; shoulder: RefObject<Group | null>; elbow: RefObject<Group | null>; thumb?: RefObject<Group | null> }) {
  return (
    <group ref={shoulder} position={[0.42 * side, -0.35, 0]}>
      <Ball r={0.13} color={YELLOW} />
      <mesh position={[0, -0.14, 0]}><capsuleGeometry args={[0.08, 0.16, 6, 12]} /><Mat color={ORANGE} /></mesh>
      <group ref={elbow} position={[0, -0.27, 0]}>
        <mesh position={[0, -0.12, 0]}><capsuleGeometry args={[0.08, 0.14, 6, 12]} /><Mat color={ORANGE} /></mesh>
        <Ball r={0.13} color={TEAL} position={[0, -0.28, 0]} />
        {thumb && (
          <group ref={thumb} position={[0, -0.28, 0]} scale={0}>
            <mesh position={[0, -0.05, 0.15]} rotation={[1.9, 0, 0]}><capsuleGeometry args={[0.05, 0.12, 4, 8]} /><Mat color={TEAL} /></mesh>
          </group>
        )}
      </group>
    </group>
  );
}

function Robot({ state, reduced }: { state: RobotState; reduced: boolean }) {
  const root = useRef<Group>(null), head = useRef<Group>(null), eyes = useRef<Group>(null);
  const sL = useRef<Group>(null), eL = useRef<Group>(null), sR = useRef<Group>(null), eR = useRef<Group>(null);
  const thumb = useRef<Group>(null), flame = useRef<Group>(null);
  const seasonal = useRobotStore((s) => s.seasonal);
  const burst = useRobotStore((s) => s.burst);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => invalidate(), [state, burst, seasonal, reduced, invalidate]);

  useFrame(({ clock }, delta) => {
    const store = useRobotStore.getState();
    const clip = resolveClip(state, store.burst, store.walking);
    const t = reduced ? 0 : clock.elapsedTime;
    const dt = Math.min(delta, 0.05);
    const s = (speed: number) => Math.sin(t * speed);
    const pose = (ref: RefObject<Group | null>, x: number, y: number, z: number) => {
      const r = ref.current?.rotation;
      if (!r) return;
      if (reduced) { r.set(x, y, z); return; }
      r.set(MathUtils.damp(r.x, x, 28, dt), MathUtils.damp(r.y, y, 28, dt), MathUtils.damp(r.z, z, 28, dt));
    };

    let l = [0, -0.5, -0.3, 0], r = [0, 0.5, -0.3, 0];
    let lift = s(2.6) * 0.09, sway = s(1.3) * 0.06, spin = s(0.8) * 0.25, nod = 0, turn = 0, tilt = s(1.1) * 0.07;
    if (clip === 'attentive') nod = 0.12;
    if (clip === 'handshake') r = [0, 2.4, 0, 0.3 + s(11) * 0.5];
    if (clip === 'clap') {
      const z = 0.4 + 0.3 * Math.abs(s(10));
      l = [-1.25, z, 0, 0]; r = [-1.25, -z, 0, 0]; spin = 0; lift = Math.abs(s(10)) * 0.1;
    }
    if (clip === 'dance') { l = [0, -2.4, 0, -0.3 - s(8) * 0.3]; r = [0, 2.4, 0, 0.3 + s(8) * 0.3]; spin = s(5) * 0.7; lift = Math.abs(s(7)) * 0.2; }
    if (clip === 'thumbs') { r = [-1.1, 0.3, -0.8, 0]; tilt = -0.16; spin = 0; }
    if (clip === 'thinking') { r = [-0.9, -0.4, -1.6, 0]; tilt = 0.22; }
    if (clip === 'shake') turn = s(14) * 0.3;
    if (clip === 'walk') { l = [0.5, -0.8, -0.3, 0]; r = [0.5, 0.8, -0.3, 0]; nod = 0.18; }

    if (root.current) { root.current.position.y = lift; root.current.rotation.set(0, spin, sway); }
    pose(head, nod, turn, tilt);
    pose(sL, l[0]!, 0, l[1]!); pose(eL, l[2]!, 0, l[3]!);
    pose(sR, r[0]!, 0, r[1]!); pose(eR, r[2]!, 0, r[3]!);
    thumb.current?.scale.setScalar(clip === 'thumbs' ? 1 : 0);
    flame.current?.scale.set(1, reduced ? 1 : 1 + s(30) * 0.2 + (clip === 'walk' ? 0.4 : 0), 1);
    eyes.current?.scale.set(1, !reduced && t % 3.5 > 3.35 ? 0.15 : 1, 1);
  });

  return (
    <group ref={root}>
      <group ref={head} position={[0, 0.35, 0]}>
        <RoundedBox args={[1.25, 1, 0.95]} radius={0.44} smoothness={6}><Mat color={ORANGE} /></RoundedBox>
        <RoundedBox args={[0.96, 0.66, 0.14]} radius={0.065} smoothness={4} position={[0, -0.04, 0.44]}><meshStandardMaterial color={NAVY} roughness={0.1} /></RoundedBox>
        <group ref={eyes} position={[0, 0.02, 0.53]}>
          {[-0.21, 0.21].map((x) => (
            <mesh key={x} position={[x, 0, 0]}><torusGeometry args={[0.11, 0.038, 10, 24, Math.PI]} /><Glow color={EYES[state]} /></mesh>
          ))}
        </group>
        <mesh position={[0, -0.12, 0.53]} rotation={[0, 0, Math.PI]}><torusGeometry args={[0.13, 0.032, 10, 24, Math.PI]} /><Glow color={EYES[state]} /></mesh>
        {[-0.34, 0.34].map((x) => (
          <mesh key={x} position={[x, -0.16, 0.525]} scale={[1.4, 0.8, 1]}><circleGeometry args={[0.065, 20]} /><Glow color={PINK} /></mesh>
        ))}
        {[-0.65, 0.65].map((x) => (
          <group key={x} position={[x, 0, 0]}>
            <Ball r={0.19} color={YELLOW} />
            <Ball r={0.09} color={TEAL} position={[x > 0 ? 0.15 : -0.15, 0, 0.02]} />
          </group>
        ))}
        {seasonal ? (
          <group position={[0, 0.54, 0]} rotation={[0, 0, -0.15]}>
            <mesh><cylinderGeometry args={[0.44, 0.46, 0.13, 20]} /><Mat color={WHITE} /></mesh>
            <mesh position={[0, 0.25, 0]}><coneGeometry args={[0.38, 0.45, 20]} /><Mat color="#FF2D4A" /></mesh>
            <Ball r={0.11} color={WHITE} position={[0, 0.52, 0]} />
          </group>
        ) : (
          <group position={[0, 0.5, 0]}>
            <mesh position={[0, 0.12, 0]}><cylinderGeometry args={[0.035, 0.035, 0.24, 10]} /><Mat color={TEAL} /></mesh>
            <Ball r={0.13} color={YELLOW} position={[0, 0.3, 0]} />
          </group>
        )}
      </group>

      <mesh position={[0, -0.52, 0]} scale={[1, 0.95, 0.85]}><sphereGeometry args={[0.42, 28, 22]} /><Mat color={ORANGE} /></mesh>
      <mesh position={[0, -0.54, 0.25]} scale={[1, 1, 0.55]}><sphereGeometry args={[0.27, 24, 18]} /><Mat color={WHITE} /></mesh>
      <Ball r={0.085} color={YELLOW} position={[0, -0.52, 0.4]} />

      <Arm side={-1} shoulder={sL} elbow={eL} />
      <Arm side={1} shoulder={sR} elbow={eR} thumb={thumb} />

      <mesh position={[0, -0.93, 0]}><cylinderGeometry args={[0.2, 0.14, 0.14, 20]} /><Mat color={TEAL} /></mesh>
      <group ref={flame} position={[0, -1, 0]}>
        <mesh position={[0, -0.2, 0]} rotation={[Math.PI, 0, 0]}><coneGeometry args={[0.16, 0.4, 16]} /><Glow color="#FF9500" /></mesh>
        <mesh position={[0, -0.12, 0.07]} rotation={[Math.PI, 0, 0]}><coneGeometry args={[0.09, 0.24, 14]} /><Glow color="#FFF04A" /></mesh>
      </group>
    </group>
  );
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

function hasWebGL() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
}

/** Scales the camera so the whole robot fits any canvas size. */
function Fit() {
  const { camera, size, invalidate } = useThree();
  useEffect(() => {
    camera.zoom = Math.min(size.width / 2, size.height / 2.9);
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, size, invalidate]);
  return null;
}

/** Fills its positioned parent. `paused` stops rendering while hidden. */
export default function Robot3D({ state, size = 44, paused = false }: { state: RobotState; size?: number; paused?: boolean }) {
  const [ok, setOk] = useState(hasWebGL);
  const reduced = useReducedMotion();
  const previous = useRef<RobotState>('idle');

  useEffect(() => {
    if (!ok) return;
    const store = useRobotStore.getState();
    store.setReady(true);
    store.triggerHandshake();
    return () => store.setReady(false);
  }, [ok]);

  useEffect(() => {
    if (state === 'listening' && previous.current === 'idle') useRobotStore.getState().triggerHandshake();
    previous.current = state;
  }, [state]);

  const fallback = <RobotMascot state={state} size={size} />;
  if (!ok) return fallback;
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-0 block">
      <Canvas
        flat
        orthographic
        camera={{ position: [0, -0.1, 5], rotation: [0, 0, 0], zoom: 30 }}
        dpr={[1, 2]}
        frameloop={paused ? 'never' : reduced ? 'demand' : 'always'}
        gl={{ alpha: true, antialias: true }}
        style={{ pointerEvents: 'none' }}
        fallback={fallback}
        onCreated={({ gl }) => gl.domElement.addEventListener('webglcontextlost', () => setOk(false), { once: true })}
      >
        <Fit />
        <ambientLight intensity={1.5} />
        <directionalLight position={[2, 3, 4]} intensity={1.4} />
        <directionalLight position={[-3, 1, 2]} intensity={0.6} color="#FFE9B0" />
        <Robot state={state} reduced={reduced} />
      </Canvas>
    </span>
  );
}