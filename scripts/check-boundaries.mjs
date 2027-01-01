#!/usr/bin/env node
// Domain-boundary check, run by `npm test` and CI.
//
// The pure domain modules below are the tested surface and the intended
// verbatim Unity-port core (CLAUDE.md). Each must:
//   1. import nothing from three (not even types), directly or through the
//      relative modules it loads at runtime;
//   2. load at runtime only other pure modules (type-only imports of anything
//      are allowed: they are erased);
//   3. touch no browser global (window, document, localStorage, navigator,
//      AudioContext, MediaRecorder) unless the reference is guarded: inside a
//      try block, or behind a `typeof X` test (an if, a ternary, an && / ||
//      chain, or an earlier early-return `if` in the same block).
//
// Parses with the TypeScript compiler API (a devDependency), so comments,
// strings, property names (`wall.window`), object keys and type positions are
// never mistaken for references. Exits 1 and lists every violation.
//
// It also keeps the AR-only and on-demand modules (AR_ONLY_MODULES,
// ON_DEMAND_MODULES) out of the entry bundle: none may be reachable from
// src/main.ts through static runtime imports. The AR ones load with the XR
// runtime at Enter AR (xrRuntimeLoader.ts), so the 2D landing page never
// downloads them; the others load on first use (a package import or export,
// a splat cloud read or written, the desktop preview).
//
// Usage: node scripts/check-boundaries.mjs [--list]

import { readFileSync, existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = resolve(ROOT, 'src');

/** Renderer-free modules (paths under src/, without .ts). Add a module here when it joins the core. */
export const PURE_MODULES = [
  // Core model and math
  'model',
  'lens',
  'pose',
  'actorPose',
  // The people who play the actors, what they do, and motion capture of the user's own
  'people',
  'movement',
  'mocap',
  'timeline',
  'history',
  'plan',
  'locomotion',
  'scan',
  'recording',
  'ueCoords',
  'bridgeUrl',
  'color',
  'timecode',
  'types/primitives',
  'gizmoMath',
  'spatialInteraction',
  'architecture',
  'wallEdits',
  'seats',
  'setKit',
  'props',
  'collab',
  'collabProtocol',
  'units',
  'keypad',
  'dimensions',
  'bundle',
  'checksum',
  // The file formats of the models a package carries for other programs
  'glb',
  'png',
  'barePicture',
  'packageSniff',
  'sceneFileKind',
  'sceneImport',
  'lightRig',
  'surfaceQuery',
  'scanGrid',
  // The desktop blocking editor's maths and the snap candidates it shares with the AR build tools (P1)
  'previewEdit',
  'snapContext',
  // Scanned room to editable walls (P3.3)
  'planeConvert',
  // What each camera sees, in words
  'aiPrompts',
  // Whom a camera is about, and its focus
  'cameraMove',
  'sceneFrames',
  'cameraSubject',
  // Room in a set, and what the scene page adds to one
  'setSpace',
  'sceneEdits',
  // Set blockout solver and offline grammar (P4.7)
  'layoutSolver',
  // What a headset session measured and logged
  'sessionReport',
  // Starter scene templates for the New Scene picker (P3)
  'templates',
  // Video Village layout, split from plan.ts so plan.ts can leave the entry
  'villageLayout',
  'guide',
  'wheel',
  'wristGlance',
  'floor',
  'registration',
  'scanFlow',
  'continuity',
  'continuityCore',
  'continuityReports',
  'appState',
  'uniforms',
  'escape',
  'audioCues',
  // The Audio Cues Studio's cue edits, patches and listeners (P3)
  'audioCueEdit',
  'generated/importSetviewPy',
  'generated/ndisplaySetupPy',
  'generated/acousticsBridgePy',
  // Engine configuration (what the scene model needs without the engines)
  'dmxConfig',
  'icvfxConfig',
  'acousticsConfig',
  'solarConfig',
  'daylight',
  'screenplayConfig',
  'profilerConfig',
  'livelinkConfig',
  'geminiKeyMigration',
  'cameraGripConfig',
  // Engines
  'dmxEngine',
  'icvfxEngine',
  'icvfxExports',
  'acousticsEngine',
  'acousticsReports',
  'boomIncursion',
  'solarEngine',
  'solarReports',
  'screenplayEngine',
  'screenplayStudio',
  'webxrProfilerEngine',
  'comfortEngine',
  'comfortAudit',
  'setDressingEngine',
  'setDressingConfig',
  'setDressingAi',
  'dressingLayout',
  // What props and dressing look like: meshes made in code
  'shapes',
  'propShapes',
  'outdoorShapes',
  'gearShapes',
  'rigShapes',
  'openingShapes',
  'wallFinishes',
  'dressingShapes',
  'atmosphere',
  'cameraGrip',
  'gaussianSplat',
  'gaussianSplatTools',
  'dailiesEngine',
  'mp4',
  'performanceGovernor',
  'nleExport',
  // The Shot Book print packet (P3), built in the exporters chunk
  'shotBook',
  'livelink',
  'livelinkStudio',
  'ue5Bridge',
  'ue5Scripts',
  'scanExporters',
  // Action tables (three.js and DOM sit behind their host interfaces)
  'controllers/menuActions',
  'controllers/contextActions',
];

const DOM_GLOBALS = new Set(['window', 'document', 'localStorage', 'navigator', 'AudioContext', 'MediaRecorder']);
const isThree = (spec) => spec === 'three' || spec.startsWith('three/');

const fileOf = (mod) => resolve(SRC, `${mod}.ts`);
const sources = new Map();
function parse(file) {
  if (!sources.has(file)) {
    const text = readFileSync(file, 'utf8');
    sources.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS));
  }
  return sources.get(file);
}

/** Imports and re-exports of a file: { spec, typeOnly, line }. Dynamic import() counts as runtime. */
function importsOf(sf) {
  const out = [];
  const line = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (n) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      let typeOnly = !!c?.isTypeOnly;
      // `import { type A, type B } from` is type-only too.
      if (!typeOnly && c && !c.name && c.namedBindings && ts.isNamedImports(c.namedBindings)) {
        typeOnly = c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly);
      }
      out.push({ spec: n.moduleSpecifier.text, typeOnly, line: line(n) });
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      out.push({ spec: n.moduleSpecifier.text, typeOnly: n.isTypeOnly, line: line(n) });
    } else if (
      ts.isCallExpression(n) &&
      n.expression.kind === ts.SyntaxKind.ImportKeyword &&
      n.arguments[0] &&
      ts.isStringLiteral(n.arguments[0])
    ) {
      out.push({ spec: n.arguments[0].text, typeOnly: false, dynamic: true, line: line(n) });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** True when `node` is (or contains) `typeof NAME`. */
function mentionsTypeof(node, name) {
  let found = false;
  const visit = (n) => {
    if (found) return;
    if (ts.isTypeOfExpression(n)) {
      const e = n.expression;
      if (ts.isIdentifier(e) && e.text === name) found = true;
      // typeof globalThis.NAME
      if (ts.isPropertyAccessExpression(e) && e.name.text === name) found = true;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

const within = (node, outer) => !!outer && node.getStart() >= outer.getStart() && node.getEnd() <= outer.getEnd();

/** Is this identifier a value reference to the global (not a key, member, declaration or type)? */
function isGlobalReference(id) {
  const p = id.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false; // obj.window
  if ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p)) && p.name === id) return false;
  if (ts.isShorthandPropertyAssignment(p)) return true; // { window } reads it
  if ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isBindingElement(p)) && p.name === id) return false;
  if (ts.isTypeOfExpression(p)) return false; // the guard itself
  if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isQualifiedName(p)) return false;
  if (ts.isLabeledStatement(p) || ts.isEnumMember(p)) return false;
  // Type positions (Window, typeof window in a type query, etc.)
  for (let a = p; a; a = a.parent) {
    if (ts.isTypeNode(a) && !ts.isExpressionWithTypeArguments(a)) return false;
    if (ts.isStatement(a) || ts.isSourceFile(a)) break;
  }
  return true;
}

/** Names a binding pattern or name declares. */
function boundNames(name, out = []) {
  if (ts.isIdentifier(name)) out.push(name.text);
  else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const el of name.elements) if (ts.isBindingElement(el)) boundNames(el.name, out);
  }
  return out;
}

/** True when NAME at `id` is a local binding (a parameter or a declaration in an enclosing scope), not the global. */
function isShadowed(id, name) {
  for (let a = id.parent; a; a = a.parent) {
    if (ts.isFunctionLike(a) && a.parameters?.some((p) => boundNames(p.name).includes(name))) return true;
    if (ts.isCatchClause(a) && a.variableDeclaration && boundNames(a.variableDeclaration.name).includes(name)) return true;
    if ((ts.isForStatement(a) || ts.isForOfStatement(a) || ts.isForInStatement(a)) && a.initializer && ts.isVariableDeclarationList(a.initializer)) {
      if (a.initializer.declarations.some((d) => boundNames(d.name).includes(name))) return true;
    }
    if (ts.isBlock(a) || ts.isSourceFile(a) || ts.isModuleBlock(a)) {
      for (const st of a.statements) {
        if (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => boundNames(d.name).includes(name))) return true;
        if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) return true;
        if (ts.isImportDeclaration(st) && st.importClause) {
          const c = st.importClause;
          if (c.name?.text === name) return true;
          if (c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.some((e) => e.name.text === name)) return true;
          if (c.namedBindings && ts.isNamespaceImport(c.namedBindings) && c.namedBindings.name.text === name) return true;
        }
      }
    }
  }
  return false;
}

/** Is the reference behind a guard (try block or a typeof test)? */
function isGuarded(id, name) {
  for (let n = id, a = id.parent; a; n = a, a = a.parent) {
    if (ts.isTryStatement(a) && within(id, a.tryBlock)) return true;
    if (ts.isIfStatement(a) && n !== a.expression && mentionsTypeof(a.expression, name)) return true;
    if (ts.isConditionalExpression(a) && n !== a.condition && mentionsTypeof(a.condition, name)) return true;
    if (
      ts.isBinaryExpression(a) &&
      n === a.right &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(a.operatorToken.kind) &&
      mentionsTypeof(a.left, name)
    ) {
      return true;
    }
    // An earlier `if (typeof NAME ...)` statement in an enclosing block (an early return).
    if (ts.isBlock(a) || ts.isSourceFile(a)) {
      for (const st of a.statements) {
        if (st.getStart() >= n.getStart()) break;
        if (ts.isIfStatement(st) && mentionsTypeof(st.expression, name)) return true;
      }
    }
  }
  return false;
}

function domReferences(sf) {
  const out = [];
  const visit = (n) => {
    if (ts.isIdentifier(n) && DOM_GLOBALS.has(n.text) && isGlobalReference(n) && !isShadowed(n, n.text) && !isGuarded(n, n.text)) {
      out.push({ name: n.text, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * Built at the first Enter AR (controllers/xrTools.ts) and loaded with the XR
 * runtime chunk, never by the 2D page: a static import of any of these from
 * a boot module would pull it, and what it imports, back into the entry.
 */
const AR_ONLY_MODULES = [
  'controllers/pinchCarry',
  'controllers/sessionWatch',
  'session',
  'input',
  'wheelView',
  'ui/wristPanel',
  'contextualRadialView',
  'guideView',
  'guide',
  'xrPerformance',
  'ui/performanceHud',
  'keypadView',
  'controllers/xrRuntime',
  'controllers/xrTools',
  'controllers/buildController',
  'controllers/scanController',
  'controllers/alignmentController',
  'controllers/menuActions',
  'controllers/contextActions',
  'controllers/dimensionCard',
  'controllers/myModels',
  'controllers/propPick',
  'controllers/arLights',
  'controllers/arPlan',
  'controllers/arCollab',
  'controllers/wristLayout',
  'smartwatch',
];

/** Loaded on first use (dynamic import), never at boot. */
const ON_DEMAND_MODULES = [
  // What cameras, lamps and rigs look like: loaded with the first of each.
  'gearShapes',
  'rigShapes',
  'lightRigRenderer',
  'cameraGripRenderer',
  // Reading a location file: loaded when one is imported, or its textured original is shown.
  'sceneImport',
  'locationImport',
  'bundle',
  'packageIo',
  'gaussianSplatTools',
  // Convert room to walls and the preview's hooks (P3.3): loaded with the preview or the XR runtime.
  'planeConvert',
  'controllers/roomConvert',
  'controllers/previewHooks',
  // The set lit by its own lamps: with the preview or an animatic, never in a headset session.
  'setLight',
  'lensBlur',
  // The sky over it, which LED walls show too: a studio layer, loaded once a scene has an LED volume.
  'sky',
  'whiteBalance',
  'icvfxRenderer',
  'ledPicture',
  // Pictures of the user's own: the floor plan, and what is on the LED walls.
  'controllers/pictureFiles',
  // Fog, light beams and dust: a studio layer, loaded once a scene has haze.
  'volumetrics',
  // Set blockout (P4.7): loaded with the Set Dressing Studio, the preview or the XR runtime.
  'layoutSolver',
  'controllers/blockout',
  // Moved out of the entry to make room under the 450 kB cap (2026-12-10):
  // Align and plan maths, the floor-plan and shot-list exporters, and the modal shell.
  'registration',
  'plan',
  'ui/modalShell',
  // Who sits where: the headset, the desktop editor, the AI prompts.
  'seats',
  'controllers/seating',
  // What can be done to a wall: the headset's pop-up, the desktop editor, the starters.
  'wallEdits',
  'dimensions',
  'controllers/wallActions',
  // Snapping and the surface query: the XR runtime and the desktop blocking editor (P1).
  'spatialInteraction',
  'snapContext',
  'surfaceQuery',
  'scanGrid',
  'controllers/surfaceQuery',
  'lightRig',
  // The desktop preview and its blocking editor (P1): loaded on the first Preview.
  'preview',
  'previewEdit',
  'previewEditTypes',
  'previewEditor',
  'ui/previewInspector',
  'controllers/previewEditHost',
  'controllers/previewWalls',
  // P3: Shot Book, Audio Cues Studio, templates, landing actions, the landing prep panel
  'shotBook',
  'exporters',
  'audioCueEdit',
  'cueTakes',
  'controllers/audioCuesController',
  'ui/modals/audioCuesStudio',
  'templates',
  'controllers/landingActions',
  'controllers/pageEdits',
  'sceneEdits',
  'setSpace',
  'aiPrompts',
  'ui/redraw',
  'ui/modals/templatePicker',
  'ui/landingPrep',
  // What the catalog's props and the set dressing look like: loaded with the first prop or the first dressing
  'shapes',
  'propShapes',
  'outdoorShapes',
  'openingShapes',
  'wallFinishes',
  'dressingShapes',
  'shapeMesh',
  'dressingLayout',
  // People: loaded with the first actor that is one
  'movement',
  'personRenderer',
  'mocap',
  // Animatics: loaded with the Dailies Studio's first render, or the preview
  'animaticVideoRenderer',
  'scenePlay',
  'videoFile',
  'mp4',
  'controllers/filmSet',
  // The walls, furniture and people as models for Unreal: loaded with a package export
  'packageModels',
  'glbModels',
  'ledModels',
  'barePicture',
  'peopleGlb',
  'glb',
  'png',
  // The takes and stills list and the headset session reports on the 2D page
  'ui/takesPanel',
  'ui/sessionsPanel',
  'ui/keptRows',
  'sessionReport',
  'sessionStore',
  // Collaboration (P2): loaded with the Collaboration dialog, a ?room= link, or the dev hooks.
  'collab',
  'collabProtocol',
  'network',
  'avatars',
  'controllers/collabController',
  'controllers/collabAppHost',
  'controllers/remotePatch',
  'ui/modals/collab',
];

const pureFiles = new Set(PURE_MODULES.map(fileOf));
const violations = [];
const rel = (f) => relative(ROOT, f);

for (const mod of PURE_MODULES) {
  const file = fileOf(mod);
  if (!existsSync(file)) {
    violations.push(`${rel(file)}: listed in PURE_MODULES but missing`);
    continue;
  }
  const sf = parse(file);
  for (const imp of importsOf(sf)) {
    if (isThree(imp.spec)) {
      violations.push(`${rel(file)}:${imp.line}: imports '${imp.spec}'${imp.typeOnly ? ' (type-only imports count too)' : ''}`);
      continue;
    }
    if (imp.typeOnly || !imp.spec.startsWith('.')) {
      if (!imp.typeOnly && !imp.spec.startsWith('node:') && !imp.spec.startsWith('.')) {
        violations.push(`${rel(file)}:${imp.line}: loads package '${imp.spec}' at runtime (pure modules use no packages)`);
      }
      continue;
    }
    const target = resolve(dirname(file), imp.spec);
    if (!pureFiles.has(target)) {
      violations.push(`${rel(file)}:${imp.line}: loads '${imp.spec}' at runtime, which is not a pure module (use \`import type\`, or add it to PURE_MODULES if it is pure)`);
    }
  }
  for (const ref of domReferences(sf)) {
    violations.push(`${rel(file)}:${ref.line}: unguarded '${ref.name}' (wrap in try, or test \`typeof ${ref.name}\` first)`);
  }
}

// The entry bundle: main.ts and everything it loads through static runtime imports.
const bootChain = new Map([[fileOf('main'), null]]);
for (const queue = [fileOf('main')]; queue.length; ) {
  const file = queue.shift();
  if (!existsSync(file)) continue;
  for (const imp of importsOf(parse(file))) {
    if (imp.typeOnly || imp.dynamic || !imp.spec.startsWith('.')) continue;
    const target = resolve(dirname(file), imp.spec);
    if (!bootChain.has(target)) {
      bootChain.set(target, { from: file, line: imp.line });
      queue.push(target);
    }
  }
}
for (const mod of [...AR_ONLY_MODULES, ...ON_DEMAND_MODULES]) {
  const file = fileOf(mod);
  if (!existsSync(file)) {
    violations.push(`${rel(file)}: listed in AR_ONLY_MODULES but missing`);
    continue;
  }
  if (!bootChain.has(file)) continue;
  const chain = [];
  for (let f = file; bootChain.get(f); f = bootChain.get(f).from) chain.unshift(`${rel(bootChain.get(f).from)}:${bootChain.get(f).line}`);
  const what = AR_ONLY_MODULES.includes(mod) ? 'AR-only' : 'loaded on demand';
  violations.push(`${rel(file)}: ${what}, but in the entry bundle through ${chain.join(' -> ')} (load it from the XR runtime, or import it with \`import type\`)`);
}

if (process.argv.includes('--list')) {
  for (const m of PURE_MODULES) console.log(`src/${m}.ts`);
}

if (violations.length) {
  console.error(`check-boundaries: ${violations.length} violation(s):`);
  for (const v of violations) console.error(`  ${v}`);
  process.exit(1);
}
console.log(
  `check-boundaries: ${PURE_MODULES.length} pure modules, no three imports, no impure runtime imports, no unguarded DOM globals; ${AR_ONLY_MODULES.length} AR-only and ${ON_DEMAND_MODULES.length} on-demand modules, none in the entry bundle`,
);
