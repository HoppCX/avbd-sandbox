// The interface on its own: invented numbers behind real signals, and a drawn plate in place of the 3D view.
// Useful for working on layout and type without a GPU. `window.ui` exposes the state to scripts that take screenshots.
import type { AppActions, AppState, LabModel } from '../../app/state.ts';
import { DESIGN_ASPECT } from '../../app/camera.ts';
import { sideNames } from '../../app/compare.ts';
import { measureInsets } from '../../app/clearance.ts';
import { createState, presentScene, stateActions } from '../../app/state.ts';
import type { SceneDef } from '../../scene/types.ts';
import type { SimStats } from '../../sim/types.ts';
import { DEFAULT_PARAMS } from '../../sim/defaults.ts';
import { mountUi } from '../App.tsx';
import { PLOT_INKS, SERIES_COLORS } from '../palette.ts';
import { CATALOG, FIRST_SCENE } from '../../app/catalog.ts';

declare global {
  interface Window {
    ui?: { state: AppState; showLab(on: boolean): void };
  }
}

export function startMock(canvas: HTMLCanvasElement, root: HTMLElement): void {
  const state = createState(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day');
  let time = 0;

  let timer = 0;
  const load = (id: string) => {
    const def = state.catalog.value.find((d) => d.id === id);
    if (!def) return;
    clearTimeout(timer);
    if (state.scene.value && def !== state.scene.value) state.coming.value = def;
    timer = window.setTimeout(() => show(def), state.scene.value ? 300 : 0);
  };
  const show = (def: SceneDef) => {
    time = 0;
    presentScene(state, def, Object.fromEntries((def.options ?? []).map((o) => [o.id, o.value])), DEFAULT_PARAMS, DEFAULT_PARAMS);
  };
  const say = (text: string) => void (state.notice.value = { text, tone: 'info' });

  const actions: AppActions = {
    ...stateActions(state),
    loadScene: load,
    prepareScene() {},
    tour() {},
    setOption: (id, value) => void (state.options.value = { ...state.options.value, [id]: value }),
    setParam: (key, value) => void (state.params.value = { ...state.params.value, [key]: value }),
    resetParams: () => void (state.params.value = state.plateParams.value),
    step: () => {
      state.playing.value = false;
      tick();
    },
    slowDown: (held) => void (state.slow.value = held),
    rewind: (held) => void (state.past.value = held ? { behind: 5, ahead: 3 } : { behind: 8, ahead: 0 }),
    scrub: (ahead) => void (state.past.value = { behind: 8 - (ahead ?? 0), ahead: ahead ?? 0 }),
    stepBack: () => undefined,
    undo: () => say('There is nothing to take back.'),
    retry: () => undefined,
    saveReplay: () => say('Video saved.'),
    reset: () => load(state.scene.value?.id ?? ''),
    setSound: (on) => void (state.sound.value = on),
    resetCamera: () => say('The camera is back where it started.'),
    shareLink: () => say('Link copied.'),
    saveImage: () => say('Picture saved.'),
    toggleRecording: () => void (state.recording.value = state.recording.value === null ? 0 : null),
    holdWorld: () => Promise.resolve(1840),
    releaseWorld: () => undefined,
    saveWorld: () => say('Saved.'),
    copyWorld: () => say('Link copied.'),
    openWorld: () => undefined,
    openKept: () => undefined,
    removeKept: (id) => void (state.shelf.value = state.shelf.value.filter((w) => w.id !== id)),
    renameWorld: () => undefined,
    turnPiece: () => undefined,
    copyPiece: () => undefined,
    compare: (rival) => void (state.compare.value = rival && { rival, names: sideNames(state.params.value, rival) }),
    drive: () => undefined,
    restart: () => location.reload(),
  };

  function tick(): void {
    time += 1 / 60;
    const wobble = (rate: number, phase: number) => 0.5 + 0.5 * Math.sin(time * rate + phase);
    const settle = Math.exp(-time * 0.35);
    const n = state.params.value.iterations;
    const stats: SimStats = {
      tick: Math.round(time * 60), bodies: 412, manifolds: 611, contacts: 1204, pairs: 940, colors: 7, jacobiBodies: 0, overflow: false, brokenJoints: 0,
      maxPenetration: 0.0021 + 0.006 * settle * wobble(5, 1) + 0.0004 * wobble(37, 0),
      maxJointError: 0.0007 + 0.011 * settle * wobble(3, 0) ** 3 + 0.0002 * wobble(51, 2),
      meanJointError: 0.0002, kineticEnergy: 3200 * settle * wobble(2, 0) + 4,
      gpu: { broadphase: 0.31, narrowphase: 0.44, coloring: 0.08, init: 0.06, primal: 0.118 * n + 0.05 * wobble(9, 0), dual: 0.021 * n, finish: 0.02 },
    };
    state.history.push(time, stats);
    if (stats.tick % 10 === 0) state.stats.value = stats;
  }

  const lab = mockLab();
  const showLab = (on: boolean) => void (state.lab.value = on ? lab : null);

  let last = performance.now(), drawn = '';
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    state.fps.value = state.fps.value * 0.95 + (1000 / Math.max(1, now - last)) * 0.05;
    last = now;
    if (state.playing.value) tick();
    if (state.recording.value !== null) state.recording.value += 1 / 60;
    const { theme } = state.view.value;
    const look = `${theme} ${window.innerWidth} ${window.innerHeight}`;
    if (look !== drawn) drawPlate(canvas, PLOT_INKS[theme], theme === 'day' ? '#f4f1ea' : '#10172a');
    drawn = look;
    state.pixelsPerMetre.value = window.innerHeight / 9;
    if (state.lab.value) {
      const w = window.innerWidth;
      state.labAnchors.value = lab.variants.map((_, i) => ({ x: w * (i + 0.5) / lab.variants.length, y: window.innerHeight * 0.68, visible: true }));
    }
  };

  state.catalog.value = CATALOG;
  load(FIRST_SCENE);
  state.status.value = { kind: 'running' };
  state.ready.value = true;
  state.past.value = { behind: 8, ahead: 0 };
  if (window.innerWidth >= 1500) state.ui.inspector.value = 'solver';
  mountUi(root, state, actions);
  window.ui = { state, showLab };
  requestAnimationFrame(frame);
}

function mockLab(): LabModel {
  const variants = ([['AVBD, 20 iterations', 'AVBD 20', 0.004], ['VBD, 20 iterations', 'VBD 20', 0.09], ['XPBD, 20 substeps', 'XPBD 20', 0.05], ['Seq. impulse, 20 iterations', 'SI 20', 0.4]] as const);
  const count = 300;
  return {
    variants: variants.map(([label, short], i) => ({ label, short, ours: i === 0, color: SERIES_COLORS[i]! })),
    plot: {
      title: 'Constraint error', xLabel: 'frames', yLabel: 'metres, logarithmic', yScale: 'log', xRange: [0, count],
      series: variants.map(([, , size], variant) => ({
        variant, count,
        x: Float32Array.from({ length: count }, (_, i) => i),
        y: Float32Array.from({ length: count }, (_, i) => size * (0.4 + 0.6 * Math.abs(Math.sin(i / 23 + variant))) * (1 + 0.3 * Math.sin(i * (1.3 + variant)))),
      })),
    },
  };
}

/** A perspective grid with a card tower in outline: enough contrast behind the panels to judge them against. */
function drawPlate(canvas: HTMLCanvasElement, inks: { ink: string; rule: string; muted: string }, page: string): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = page;
  ctx.fillRect(0, 0, w, h);
  const horizon = h * 0.42;
  ctx.strokeStyle = inks.rule;
  ctx.beginPath();
  for (let i = -30; i <= 30; i++) {
    ctx.moveTo(w / 2 + i * 26, horizon);
    ctx.lineTo(w / 2 + i * 190, h);
  }
  for (let k = 0; k < 12; k++) {
    const y = horizon + (h - horizon) / (1 + k * 0.7);
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  // The frame a scene is composed for, where the application would show it.
  const free = measureInsets({ width: w, height: h });
  const x0 = (free.left + w - free.right) / 2, y0 = (free.top + h - free.bottom) / 2;
  const tall = Math.min(h, (w - free.left - free.right) / DESIGN_ASPECT, (h - free.top - free.bottom) / 0.8);
  ctx.strokeRect(x0 - (tall * DESIGN_ASPECT) / 2, y0 - tall / 2, tall * DESIGN_ASPECT, tall);
  const s = tall * 0.1;
  const base = y0 + tall * 0.3;
  ctx.strokeStyle = inks.muted;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (let row = 0; row < 6; row++) {
    for (let i = 0; i < 6 - row; i++) {
      const x = x0 + (i - (5 - row) / 2) * s;
      const y = base - row * s;
      ctx.moveTo(x - s * 0.42, y);
      ctx.lineTo(x, y - s * 0.94);
      ctx.lineTo(x + s * 0.42, y);
      if (i < 5 - row) {
        ctx.moveTo(x, y - s * 0.97);
        ctx.lineTo(x + s, y - s * 0.97);
      }
    }
  }
  ctx.stroke();
}
