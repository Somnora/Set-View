// ---------------------------------------------------------------------------
// What carries a camera: the pieces cameraGripRenderer.ts puts together and
// moves. A piece that follows the camera's every turn is in the camera's own
// space (gearShapes.ts: the origin is the point it films from, looking to -Z);
// one that has a joint has it at its origin.
// PURE DOMAIN MODULE - ZERO Three.js or DOM imports. Loaded with the first rig.
// ---------------------------------------------------------------------------

import { CAMERA_ABOVE_M, CAMERA_BELOW_M } from './gearShapes.ts';
import { THREE_WAYS } from './propShapes.ts';
import { BLACK, IRON, RUBBER, Shape, STEEL, tone, type ShapeMesh } from './shapes.ts';

const QUARTER = Math.PI / 2;
const GRAPHITE = 0x434a54;
const CARBON = 0x26292e;
const RED = 0xb3363a;

function made(build: (s: Shape) => void): ShapeMesh {
  const s = new Shape();
  build(s);
  return s.mesh(false);
}

// --- the fluid head -----------------------------------------------------------

/** A fluid head tilts about an axis this far below the point the camera films from. */
export const AXIS_BELOW_M = CAMERA_BELOW_M + 0.05;
/** What stands under the head meets it this far below that axis. */
export const HEAD_M = 0.1;

/** The half of a fluid head that tilts with the camera: its plate, and the bar one holds. */
export const headTop = (): ShapeMesh => made((s) => {
  const y = -CAMERA_BELOW_M;
  s.box(IRON, 0.07, 0.01, 0.17, 0, y - 0.01, 0.03, { r: 0.002 });
  s.box(GRAPHITE, 0.112, 0.018, 0.12, 0, y - 0.028, 0, { r: 0.004 });
  s.both((x) => {
    s.box(GRAPHITE, 0.018, 0.05, 0.07, x * 0.047, y - 0.072, 0, { r: 0.005 });
    s.turned(BLACK, [0, 0, 0.03, 0, 0.03, 0.01, 0.024, 0.016, 0, 0.016], x * 0.055, -AXIS_BELOW_M, 0, { rz: -x * QUARTER, sides: 14 });
  });
  s.tube(STEEL, 0.007, [0.066, y - 0.045, 0, 0.078, y - 0.062, 0.12, 0.092, y - 0.13, 0.33]);
  s.tube(RUBBER, 0.0145, [0.091, y - 0.127, 0.32, 0.099, y - 0.166, 0.44]);
});

/** The half that only pans, from the tilt axis (its origin) down to what it stands on. */
export const headBase = (): ShapeMesh => made((s) => {
  s.box(IRON, 0.07, 0.044, 0.072, 0, -0.024, 0, { r: 0.012 });
  s.turned(GRAPHITE, [0, -0.062, 0.05, -0.062, 0.05, -0.032, 0.045, -0.024, 0, -0.024], 0, 0, 0);
  s.turned(0xc9a13b, [0, -0.067, 0.046, -0.067, 0.046, -0.062, 0, -0.062], 0, 0, 0);
  s.turned(IRON, [0, -0.128, 0.03, -0.128, 0.064, -0.104, 0.064, -0.074, 0.054, -0.067, 0, -0.067], 0, 0, 0);
});

// --- the tripod ---------------------------------------------------------------

/** How long a leg is drawn; a rig makes it as long as it needs to be. */
export const LEG_M = 1.45;

/** One leg, hanging down from its joint: two tubes, and a third that slides out between them. */
export const tripodLeg = (): ShapeMesh => made((s) => {
  const upper = 0.82;
  s.box(IRON, 0.032, 0.05, 0.072, 0, -0.062, 0, { r: 0.006 });
  s.both((z) => s.tube(CARBON, 0.0115, [0, -0.05, z * 0.026, 0, -upper, z * 0.022]));
  s.tube(tone(CARBON, 1.5), 0.0105, [0, -0.5, 0, 0, -LEG_M + 0.03, 0]);
  s.box(IRON, 0.036, 0.055, 0.072, 0, -upper - 0.03, 0, { r: 0.006 });
  s.box(RED, 0.012, 0.028, 0.024, 0.021, -upper - 0.018, 0, { r: 0.003 });
  s.turned(RUBBER, [0, -LEG_M, 0.021, -LEG_M, 0.024, -LEG_M + 0.018, 0.014, -LEG_M + 0.05, 0, -LEG_M + 0.05], 0, 0, 0, { sides: 12 });
});

/** What keeps the feet from sliding apart: three arms, 1 m long, lying on the floor. */
export const spreader = (): ShapeMesh => made((s) => {
  s.turned(IRON, [0, 0.004, 0.12, 0.004, 0.12, 0.024, 0, 0.024], 0, 0, 0, { sides: 18 });
  for (let i = 0; i < 3; i++) s.at(0, 0, 0, () => {
    s.box(CARBON, 0.88, 0.012, 0.055, 0.52, 0.006, 0, { r: 0.003 });
    s.box(IRON, 0.09, 0.02, 0.085, 0.955, 0.004, 0, { r: 0.005 });
  }, { ry: (i * Math.PI * 2) / 3 });
});

// --- the dolly ----------------------------------------------------------------

/** A dolly on its wheels, rolling along Z: the camera's column stands in its middle, a seat behind it. */
export const dolly = (): ShapeMesh => made((s) => {
  const deck = 0x3d4a5a;
  s.box(deck, 0.4, 0.15, 0.9, 0, 0.11, 0, { r: 0.02 });
  s.both((x) => {
    s.box(tone(STEEL, 0.62), 0.16, 0.018, 0.86, x * 0.275, 0.2, 0, { r: 0.004 });
    s.box(deck, 0.02, 0.05, 0.86, x * 0.35, 0.168, 0, { r: 0.004 });
    s.both((z) => {
      s.box(IRON, 0.09, 0.07, 0.2, x * 0.29, 0.115, z * 0.38, { r: 0.012 });
      // Two wheels to a corner, on the rail.
      s.both((k) => s.turned(RUBBER, [0, -0.018, 0.05, -0.018, 0.056, -0.012, 0.056, 0.012, 0.05, 0.018, 0, 0.018], x * 0.31, 0.078, z * 0.38 + k * 0.062, { rz: QUARTER, sides: 16 }));
    });
  });
  s.turned(IRON, [0.16, 0.255, 0.13, 0.275, 0.1, 0.29, 0.095, 0.42, 0, 0.42], 0, 0, 0, { sides: 22 });
  // The grip pushes here.
  s.tube(STEEL, 0.014, [-0.2, 0.24, 0.42, -0.2, 0.86, 0.6, -0.2, 0.93, 0.62, 0.2, 0.93, 0.62, 0.2, 0.86, 0.6, 0.2, 0.24, 0.42]);
  s.both((x) => s.tube(RUBBER, 0.02, [x * 0.05, 0.93, 0.62, x * 0.19, 0.93, 0.62]));
  // The operator sits here.
  s.tube(STEEL, 0.02, [0, 0.25, -0.34, 0, 0.56, -0.34]);
  s.turned(BLACK, [0, 0, 0.15, 0, 0.17, 0.02, 0.165, 0.05, 0.13, 0.062, 0, 0.055], 0, 0.55, -0.34);
});

/** The dolly's lifting column, 1 m high: a rig makes it as high as it needs to be. */
export const column = (): ShapeMesh => made((s) => {
  s.turned(STEEL, [0, 0, 0.062, 0, 0.062, 0.5, 0.05, 0.505, 0.05, 1, 0, 1], 0, 0, 0, { sides: 20 });
});

/** Half a circle of track, `radius` around its origin, on the side of +Z. */
export const track = (radius: number): ShapeMesh => made((s) => {
  const steps = Math.min(72, Math.max(16, Math.round(radius * 9))), ties = 2 * Math.max(3, Math.round(radius * 1.7));
  s.bare(() => {
    s.both((side) => {
      const r = radius + side * 0.31, rail: number[] = [];
      for (let i = 0; i <= steps; i++) rail.push(Math.cos((i / steps) * Math.PI) * r, 0.032, Math.sin((i / steps) * Math.PI) * r);
      s.tube(STEEL, 0.02, rail, { sides: 6 });
    });
    for (let i = 0; i <= ties; i++) {
      const a = (i / ties) * Math.PI;
      s.box(CARBON, 0.74, 0.014, 0.06, Math.cos(a) * radius, 0, Math.sin(a) * radius, { r: 0.002, ry: -a });
    }
  });
});

// --- cranes -------------------------------------------------------------------

/** The arm of a jib from its pivot out to -Z: a lattice that narrows, and the weights behind that balance it. */
export const jibArm = (length: number): ShapeMesh => made((s) => {
  const half = (z: number) => 0.11 - 0.055 * (z / length);
  const bays = Math.min(18, Math.max(3, Math.round(length / 0.55)));
  s.bare(() => {
    s.both((x) => s.both((y) => s.tube(CARBON, 0.013, [x * 0.11, y * 0.11, 0.35, x * half(0), y * half(0), 0, x * half(length), y * half(length), -length + 0.05])));
    for (let i = 0; i < bays; i++) {
      const z0 = (i * (length - 0.05)) / bays, z1 = ((i + 1) * (length - 0.05)) / bays, a = half(z0), b = half(z1), t = i % 2 ? 1 : -1;
      s.both((e) => {
        s.tube(STEEL, 0.0065, [e * a, -t * a, -z0, e * b, t * b, -z1], { sides: 5 });
        s.tube(STEEL, 0.0065, [-t * a, e * a, -z0, t * b, e * b, -z1], { sides: 5 });
      });
    }
  });
  const tip = half(length);
  s.box(IRON, tip * 2 + 0.03, tip * 2 + 0.03, 0.06, 0, -tip - 0.015, -length + 0.03, { r: 0.006 });
  s.turned(IRON, [0, -0.17, 0.05, -0.17, 0.05, 0.17, 0, 0.17], 0, 0, 0, { rz: QUARTER, sides: 16 });
  weights(s, 1.15);
});

/** The arm of a telescoping crane: sections that slide out of each other. */
export const technoArm = (length: number): ShapeMesh => made((s) => {
  const parts = 4;
  for (let i = 0; i < parts; i++) {
    const w = 0.3 - i * 0.05, from = i ? (length * i) / parts - 0.25 : -0.5, to = (length * (i + 1)) / parts;
    s.box(i % 2 ? 0x5b6672 : 0x48525e, w, w, to - from, 0, -w / 2, -(from + to) / 2, { r: 0.012 });
    s.box(CARBON, w + 0.024, w + 0.024, 0.07, 0, -(w + 0.024) / 2, -to + 0.035, { r: 0.008 });
  }
  s.turned(IRON, [0, -0.22, 0.07, -0.22, 0.07, 0.22, 0, 0.22], 0, 0, 0, { rz: QUARTER, sides: 18 });
  weights(s, 1.35);
});

/** A bucket of weights around z, on the short end of an arm. */
function weights(s: Shape, z: number): void {
  s.box(CARBON, 0.2, 0.2, z - 0.3, 0, -0.1, (z + 0.3) / 2, { r: 0.01 });
  s.box(IRON, 0.46, 0.03, 0.52, 0, -0.26, z, { r: 0.006 });
  for (let i = 0; i < 5; i++) s.box(tone(STEEL, i % 2 ? 0.62 : 0.72), 0.4, 0.4, 0.085, 0, -0.225, z + (i - 2) * 0.094, { r: 0.01 });
}

/** What a crane stands on: a cross with a jack at each end, and the post up to the arm's pivot, `pivot` high. */
export const craneBase = (pivot: number): ShapeMesh => made((s) => {
  for (let i = 0; i < 4; i++) s.at(0, 0, 0, () => {
    s.box(0x3d4a5a, 0.11, 0.1, 0.86, 0, 0.13, 0.43, { r: 0.012 });
    s.turned(STEEL, [0, 0.03, 0.018, 0.03, 0.018, 0.3, 0, 0.3], 0, 0, 0.8, { sides: 10 });
    s.turned(IRON, [0, 0, 0.09, 0, 0.09, 0.012, 0.03, 0.035, 0, 0.035], 0, 0, 0.8, { sides: 16 });
    s.turned(RUBBER, [0, -0.025, 0.075, -0.025, 0.08, 0, 0.075, 0.025, 0, 0.025], 0, 0.08, 0.6, { rz: QUARTER, sides: 16 });
  }, { ry: Math.PI / 4 + i * QUARTER });
  s.turned(0x3d4a5a, [0, 0.1, 0.24, 0.1, 0.24, 0.25, 0.13, 0.3, 0.11, pivot - 0.2, 0.17, pivot - 0.18, 0.17, pivot - 0.13, 0, pivot - 0.13], 0, 0, 0, { sides: 22 });
});

/** The fork that holds the arm: its pivot is the origin. */
export const craneFork = (width: number): ShapeMesh => made((s) => {
  s.box(IRON, width + 0.08, 0.03, 0.18, 0, -0.14, 0, { r: 0.006 });
  s.both((x) => s.box(IRON, 0.03, 0.2, 0.16, x * (width / 2 + 0.025), -0.14, 0, { r: 0.01 }));
});

/** The post from the end of a crane's arm up to the camera's head, `tall` high. */
export const craneNose = (tall: number): ShapeMesh => made((s) => {
  s.turned(IRON, [0, 0, 0.06, 0, 0.06, 0.02, 0.042, 0.03, 0.042, tall, 0, tall], 0, 0, 0, { sides: 16 });
});

// --- worn and flown -----------------------------------------------------------

/** A Steadicam, in the camera's space: the stage, the post with its gimbal, the lower spar, and the arm to the operator's vest. */
export const steadicam = (): ShapeMesh => made((s) => {
  const y = -CAMERA_BELOW_M;
  s.box(GRAPHITE, 0.13, 0.028, 0.19, 0, y - 0.028, 0.02, { r: 0.005 });
  s.both((x) => s.turned(STEEL, [0, 0, 0.011, 0, 0.011, 0.014, 0, 0.014], x * 0.064, y - 0.014, 0.05, { rz: -x * QUARTER, sides: 10 }));
  s.tube(CARBON, 0.02, [0, y - 0.03, 0, 0, y - 0.68, 0]);
  s.turned(RUBBER, [0, -0.13, 0.026, -0.13, 0.03, -0.09, 0.026, -0.04, 0.031, 0, 0, 0], 0, y - 0.24, 0);
  s.turned(0xc9a13b, [0, -0.012, 0.044, -0.012, 0.044, 0.012, 0, 0.012], 0, y - 0.215, 0);
  // The lower spar: monitor in front, for eyes that look down, and batteries behind.
  s.box(GRAPHITE, 0.05, 0.03, 0.4, 0, y - 0.7, 0, { r: 0.006 });
  s.at(0, y - 0.62, -0.21, () => {
    s.box(BLACK, 0.19, 0.022, 0.125, 0, -0.011, 0, { r: 0.005 });
    s.as('glow', () => {
      s.box(0x8aa6bd, 0.168, 0.001, 0.05, 0, 0.011, -0.0255, { r: 0 });
      s.box(0x4a4d4c, 0.168, 0.001, 0.05, 0, 0.011, 0.0255, { r: 0 });
    });
  }, { rx: 0.6 });
  s.tube(IRON, 0.008, [0, y - 0.69, -0.19, 0, y - 0.63, -0.2]);
  s.both((x) => s.box(0x30343a, 0.075, 0.13, 0.05, x * 0.041, y - 0.75, 0.19, { r: 0.008 }));
  // The arm: two bones, each a pair of bars with a spring between them, as if the operator stood behind to the right.
  const elbow = [0.3, y - 0.22, 0.1] as const, vest = [0.26, y - 0.24, 0.42] as const;
  s.tube(STEEL, 0.009, [0.04, y - 0.215, 0, 0.08, y - 0.215, 0.012, 0.09, y - 0.19, 0.016]);
  for (const [a, b] of [[[0.09, y - 0.2, 0.016], elbow], [elbow, vest]] as const) {
    s.both((k) => s.tube(tone(STEEL, 0.75), 0.009, [a[0], a[1] + k * 0.026, a[2], b[0], b[1] + k * 0.026, b[2]]));
    s.tube(BLACK, 0.013, [a[0], a[1], a[2], b[0], b[1], b[2]]);
  }
  for (const [x, h, z] of [[0.09, y - 0.2, 0.016], elbow, vest]) s.turned(IRON, [0, -0.045, 0.02, -0.045, 0.02, 0.045, 0, 0.045], x, h, z, { sides: 12 });
});

/** A shoulder rig, in the camera's space: the pad, two grips on a bar, and the line that takes the weight. */
export const shoulderRig = (): ShapeMesh => made((s) => {
  const y = -CAMERA_BELOW_M;
  s.box(BLACK, 0.12, 0.045, 0.17, 0, y - 0.045, 0.1, { r: 0.018, puff: -0.012 });
  s.tube(STEEL, 0.0075, [-0.2, y - 0.012, -0.13, 0.2, y - 0.012, -0.13]);
  s.box(IRON, 0.09, 0.022, 0.03, 0, y - 0.022, -0.13, { r: 0.004 });
  s.both((x) => {
    s.turned(IRON, [0, -0.012, 0.02, -0.012, 0.02, 0.012, 0, 0.012], x * 0.2, y - 0.012, -0.13, { rz: QUARTER, sides: 12 });
    s.tube(RUBBER, [0.015, 0.019, 0.016, 0.02], [x * 0.2, y - 0.03, -0.128, x * 0.205, y - 0.07, -0.12, x * 0.208, y - 0.11, -0.112, x * 0.21, y - 0.155, -0.1]);
  });
  s.tube(0xf59e0b, 0.0025, [0, CAMERA_ABOVE_M, 0.05, 0, CAMERA_ABOVE_M + 0.62, 0.12], { sides: 5 });
  s.tube(IRON, 0.011, [0, CAMERA_ABOVE_M + 0.61, 0.1, 0, CAMERA_ABOVE_M + 0.66, 0.2, 0, CAMERA_ABOVE_M + 0.6, 0.5]);
});

/** Where a drone's motors are: this far out along each diagonal, and how big a rotor is (its radius). */
export const MOTOR_M = 0.44, ROTOR_M = 0.2;
/** The body of a drone stands this far over the point its camera films from, and its rotors over its body. */
export const DRONE_ABOVE_M = CAMERA_ABOVE_M + 0.2, ROTOR_ABOVE_M = 0.075;

/** A heavy-lift drone without its rotors: its body is the origin. It lands on its own legs. */
export const drone = (): ShapeMesh => made((s) => {
  s.box(CARBON, 0.24, 0.075, 0.3, 0, -0.035, 0, { r: 0.03 });
  s.box(0x30343a, 0.12, 0.06, 0.2, 0, 0.035, 0.01, { r: 0.014 });
  s.as('glow', () => s.both((x) => s.box(x < 0 ? 0xe5484d : 0x54d17a, 0.012, 0.008, 0.012, x * 0.108, 0.004, -0.15, { r: 0.002 })));
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4, x = Math.cos(a), z = Math.sin(a);
    s.tube(CARBON, 0.0135, [x * 0.1, 0, z * 0.1, x * MOTOR_M, 0.012, z * MOTOR_M]);
    s.turned(0x30343a, [0, -0.03, 0.026, -0.03, 0.034, 0, 0.034, 0.03, 0.028, 0.044, 0, 0.044], x * MOTOR_M, 0.02, z * MOTOR_M, { sides: 14 });
    s.turned(STEEL, [0, 0, 0.008, 0, 0.006, 0.018, 0, 0.018], x * MOTOR_M, 0.062, z * MOTOR_M, { sides: 8 });
  }
  // The gimbal takes the camera by its handle.
  s.turned(IRON, [0, -0.2, 0.018, -0.2, 0.018, -0.09, 0.045, -0.075, 0.045, -0.035, 0, -0.035], 0, 0, 0, { sides: 16 });
  s.both((x) => {
    s.tube(CARBON, 0.01, [x * 0.1, -0.02, 0, x * 0.26, -0.3, 0, x * 0.29, -0.5, 0]);
    s.tube(CARBON, 0.01, [x * 0.29, -0.505, -0.19, x * 0.29, -0.505, 0.19]);
  });
});

/** Two blades, and the disc one sees when they spin. */
export const rotor = (): ShapeMesh => made((s) => {
  s.box(BLACK, ROTOR_M * 2, 0.004, 0.024, 0, 0, 0, { r: 0.001 });
  s.as('glass', () => s.turned(0x9fb4c7, [ROTOR_M, 0.001, 0, 0.001], 0, 0, 0, { sides: 24 }));
});

// --- the cable ----------------------------------------------------------------

/** The carriage of a cable camera, hanging from the cable at its origin, which runs along X. */
export const carriage = (): ShapeMesh => made((s) => {
  s.box(GRAPHITE, 0.46, 0.13, 0.17, 0, -0.19, 0, { r: 0.018 });
  s.both((x) => {
    s.box(IRON, 0.05, 0.13, 0.03, x * 0.16, -0.09, 0, { r: 0.006 });
    s.turned(0xd97706, [0, -0.016, 0.042, -0.016, 0.034, 0, 0.042, 0.016, 0, 0.016], x * 0.16, 0.036, 0, { rx: QUARTER, sides: 16 });
  });
  s.as('glow', () => s.box(0x54d17a, 0.02, 0.01, 0.002, 0.15, -0.1, 0.086, { r: 0 }));
});

/** Three struts from the camera's handle up to a rod, in the camera's space but upright: its origin is the handle. */
export const hanger = (): ShapeMesh => made((s) => {
  for (const [x, z] of THREE_WAYS) s.tube(IRON, 0.006, [x * 0.012, 0.012, z * 0.05, 0, 0.16, 0]);
  s.box(IRON, 0.035, 0.014, 0.16, 0, 0, 0, { r: 0.004 });
  s.turned(BLACK, [0, 0.13, 0.026, 0.13, 0.026, 0.17, 0.014, 0.18, 0, 0.18], 0, 0, 0, { sides: 14 });
});

/** The rod between the two, 1 m long from its origin up: a rig makes it as long as it needs to be. */
export const rod = (): ShapeMesh => made((s) => s.tube(IRON, 0.011, [0, 0, 0, 0, 1, 0]));
