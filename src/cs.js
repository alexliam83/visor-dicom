// Inicialización de Cornerstone3D, herramientas y grupos de herramientas.
import {
  init as coreInit, RenderingEngine, Enums, getShouldUseCPURendering, setUseCPURendering,
} from '@cornerstonejs/core';
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';
import * as cst from '@cornerstonejs/tools';

const {
  ToolGroupManager, Enums: TE, addTool,
  WindowLevelTool, PanTool, ZoomTool, StackScrollTool, MagnifyTool,
  LengthTool, AngleTool, CobbAngleTool, EllipticalROITool, RectangleROITool, PlanarFreehandROITool,
  ProbeTool, ArrowAnnotateTool, BidirectionalTool, CrosshairsTool, TrackballRotateTool,
} = cst;

export const MB = TE.MouseBindings;
export const RENDERING_ENGINE_ID = 're';
export const STACK_GROUP = 'stack';
export const MPR_GROUP = 'mpr';
export const VR_GROUP = 'vr';

// Herramientas que se pueden asignar al botón izquierdo desde la barra.
export const PRIMARY_TOOLS = {
  wl: WindowLevelTool.toolName,
  pan: PanTool.toolName,
  zoom: ZoomTool.toolName,
  scroll: StackScrollTool.toolName,
  mag: MagnifyTool.toolName,
  len: LengthTool.toolName,
  ang: AngleTool.toolName,
  cobb: CobbAngleTool.toolName,
  ell: EllipticalROITool.toolName,
  rect: RectangleROITool.toolName,
  free: PlanarFreehandROITool.toolName,
  probe: ProbeTool.toolName,
  arrow: ArrowAnnotateTool.toolName,
  bidir: BidirectionalTool.toolName,
};

export const TOOL_LABELS = {
  [LengthTool.toolName]: 'Longitud',
  [AngleTool.toolName]: 'Ángulo',
  [CobbAngleTool.toolName]: 'Ángulo de Cobb',
  [EllipticalROITool.toolName]: 'ROI elíptica',
  [RectangleROITool.toolName]: 'ROI rectangular',
  [PlanarFreehandROITool.toolName]: 'ROI a mano alzada',
  [ProbeTool.toolName]: 'Sonda',
  [ArrowAnnotateTool.toolName]: 'Flecha',
  [BidirectionalTool.toolName]: 'Bidireccional',
};

// Pellizcar con dos dedos hace zoom y, a la vez, desplaza la imagen.
const ZOOM_CONFIG = { pinchToZoom: true, pan: true };
// Enlaces por defecto: ratón + gestos (2 dedos zoom/mover, 3 dedos cortes)
const DEFAULT_BINDINGS = {
  pan: [{ mouseButton: MB.Auxiliary }],
  zoom: [{ mouseButton: MB.Secondary }, { numTouchPoints: 2 }],
  scroll: [{ mouseButton: MB.Wheel }, { numTouchPoints: 3 }],
};

export let renderingEngine;
export let cpuOnly = false;

export async function initCornerstone({ askText }) {
  await coreInit();
  cpuOnly = getShouldUseCPURendering();
  if (cpuOnly) setUseCPURendering(true);
  const workers = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 8) - 1);
  dicomImageLoaderInit({ maxWebWorkers: workers });
  cst.init();

  const arrowConfig = {
    getTextCallback: (done) => askText('Texto de la flecha', '').then((t) => done(t ?? '')),
    changeTextCallback: (data, _evt, done) => askText('Editar texto', data?.data?.text || '').then((t) => done(t ?? data?.data?.text)),
  };

  [
    WindowLevelTool, PanTool, ZoomTool, StackScrollTool, MagnifyTool, LengthTool, AngleTool, CobbAngleTool,
    EllipticalROITool, RectangleROITool, PlanarFreehandROITool, ProbeTool, ArrowAnnotateTool, BidirectionalTool,
    CrosshairsTool, TrackballRotateTool,
  ].forEach((T) => addTool(T));

  // Grupo para visores de pila (rejilla)
  const g = ToolGroupManager.createToolGroup(STACK_GROUP);
  Object.values(PRIMARY_TOOLS).forEach((name) => {
    if (name === ArrowAnnotateTool.toolName) g.addTool(name, arrowConfig);
    else if (name === ZoomTool.toolName) g.addTool(name, ZOOM_CONFIG);
    else g.addTool(name);
  });
  g.setToolActive(WindowLevelTool.toolName, { bindings: [{ mouseButton: MB.Primary }] });
  g.setToolActive(PanTool.toolName, { bindings: DEFAULT_BINDINGS.pan });
  g.setToolActive(ZoomTool.toolName, { bindings: DEFAULT_BINDINGS.zoom });
  g.setToolActive(StackScrollTool.toolName, { bindings: DEFAULT_BINDINGS.scroll });
  // Las herramientas de medida quedan "pasivas": se ven y se pueden editar.
  Object.values(PRIMARY_TOOLS).forEach((name) => {
    if (TOOL_LABELS[name]) g.setToolPassive(name);
  });

  renderingEngine = new RenderingEngine(RENDERING_ENGINE_ID);
  return { cpuOnly };
}

export function setPrimaryTool(key) {
  const g = ToolGroupManager.getToolGroup(STACK_GROUP);
  const name = PRIMARY_TOOLS[key];
  if (!g || !name) return;
  const current = g.getActivePrimaryMouseButtonTool();
  if (current) {
    // La herramienta que deja el botón izquierdo vuelve a su estado por defecto.
    if (TOOL_LABELS[current]) g.setToolPassive(current);
    else if (current === PanTool.toolName) g.setToolActive(current, { bindings: DEFAULT_BINDINGS.pan });
    else if (current === ZoomTool.toolName) g.setToolActive(current, { bindings: DEFAULT_BINDINGS.zoom });
    else if (current === StackScrollTool.toolName) g.setToolActive(current, { bindings: DEFAULT_BINDINGS.scroll });
    else g.setToolPassive(current);
  }
  const extra = [];
  if (name === PanTool.toolName) extra.push(...DEFAULT_BINDINGS.pan);
  if (name === ZoomTool.toolName) extra.push(...DEFAULT_BINDINGS.zoom);
  if (name === StackScrollTool.toolName) extra.push(...DEFAULT_BINDINGS.scroll);
  g.setToolActive(name, { bindings: [{ mouseButton: MB.Primary }, ...extra] });
}

export function ensureMprGroups() {
  if (!ToolGroupManager.getToolGroup(MPR_GROUP)) {
    const m = ToolGroupManager.createToolGroup(MPR_GROUP);
    m.addTool(CrosshairsTool.toolName, {
      getReferenceLineColor: (id) => ({ mprAx: '#38bdf8', mprSag: '#f87171', mprCor: '#4ade80' })[id] || '#ffffff',
      getReferenceLineControllable: () => true,
      getReferenceLineDraggableRotatable: () => true,
      getReferenceLineSlabThicknessControlsOn: () => false,
    });
    m.addTool(WindowLevelTool.toolName);
    m.addTool(PanTool.toolName);
    m.addTool(ZoomTool.toolName, ZOOM_CONFIG);
    m.addTool(StackScrollTool.toolName);
    m.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MB.Auxiliary }] });
    m.setToolActive(ZoomTool.toolName, { bindings: DEFAULT_BINDINGS.zoom });
    m.setToolActive(StackScrollTool.toolName, { bindings: DEFAULT_BINDINGS.scroll });
    m.setToolActive(WindowLevelTool.toolName, { bindings: [{ mouseButton: MB.Primary, modifierKey: TE.KeyboardBindings.Shift }] });
  }
  if (!ToolGroupManager.getToolGroup(VR_GROUP)) {
    const v = ToolGroupManager.createToolGroup(VR_GROUP);
    v.addTool(TrackballRotateTool.toolName);
    v.addTool(PanTool.toolName);
    v.addTool(ZoomTool.toolName, ZOOM_CONFIG);
    v.setToolActive(TrackballRotateTool.toolName, { bindings: [{ mouseButton: MB.Primary }] });
    v.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MB.Auxiliary }] });
    v.setToolActive(ZoomTool.toolName, { bindings: [{ mouseButton: MB.Secondary }, { mouseButton: MB.Wheel }, { numTouchPoints: 2 }] });
  }
}

// La cruz se activa cuando los tres visores ya están en el grupo.
export function activateCrosshairs(on) {
  const m = ToolGroupManager.getToolGroup(MPR_GROUP);
  if (!m) return;
  if (on) m.setToolActive(CrosshairsTool.toolName, { bindings: [{ mouseButton: MB.Primary }] });
  else m.setToolDisabled(CrosshairsTool.toolName);
}

export { Enums, cst };
