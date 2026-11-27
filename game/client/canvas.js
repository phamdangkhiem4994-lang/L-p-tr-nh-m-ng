export function paint(canvas, strokes) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(rect.width * ratio), height = Math.round(rect.height * ratio);
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, rect.width, rect.height);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const stroke of strokes || []) {
    if (!stroke.points?.length) continue;
    ctx.strokeStyle = stroke.color; ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.size * rect.width / 800;
    const first = stroke.points[0];
    ctx.beginPath(); ctx.arc(first.x * rect.width, first.y * rect.height, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(first.x * rect.width, first.y * rect.height);
    for (const point of stroke.points.slice(1)) ctx.lineTo(point.x * rect.width, point.y * rect.height);
    ctx.stroke();
  }
}
export function observeDrawing(canvas, strokes) {
  const observer = new ResizeObserver(() => paint(canvas, strokes));
  observer.observe(canvas); paint(canvas, strokes);
  return () => observer.disconnect();
}
function shapePoints(shape, start, end) {
  if (shape === 'line') return [start, end];
  if (shape === 'rectangle') return [start, {x:end.x,y:start.y}, end, {x:start.x,y:end.y}, start];
  const cx = (start.x + end.x) / 2, cy = (start.y + end.y) / 2;
  const rx = Math.abs(end.x - start.x) / 2, ry = Math.abs(end.y - start.y) / 2;
  const points = Array.from({length: 48}, (_, i) => {
    const angle = i * Math.PI * 2 / 48;
    return {x:Math.max(0,Math.min(1,cx + rx * Math.cos(angle))), y:Math.max(0,Math.min(1,cy + ry * Math.sin(angle)))};
  });
  points.push(points[0]);
  return points;
}
export class DrawingPad {
  constructor(canvas, strokes = [], onChange = () => {}) {
    Object.assign(this, { canvas, strokes, onChange, color: '#302c38', size: 5, locked: false, pointer: null });
    this.redoStrokes = [];
    this.inkColor = this.color;
    this.erasing = false;
    this.shape = null;
    this.activeShape = null;
    this.brushSize = 5;
    this.eraserSize = 20;
    this.abort = new AbortController();
    const options = { signal: this.abort.signal };
    canvas.addEventListener('pointerdown', event => this.down(event), options);
    canvas.addEventListener('pointermove', event => this.move(event), options);
    canvas.addEventListener('pointerup', event => this.end(event), options);
    canvas.addEventListener('pointercancel', event => this.end(event), options);
    canvas.addEventListener('lostpointercapture', event => this.end(event), options);
    this.observer = new ResizeObserver(() => this.render()); this.observer.observe(canvas);
    this.render();
  }
  point(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
  }
  down(event) {
    if (this.locked || this.pointer !== null || event.button !== 0) return;
    event.preventDefault(); this.pointer = event.pointerId;
    this.canvas.setPointerCapture(event.pointerId);
    this.redoStrokes.length = 0;
    const start = this.point(event);
    this.activeShape = this.shape ? {kind:this.shape, start} : null;
    this.strokes.push({ color: this.color, size: this.size, points: [start] });
    this.render(); this.onChange(this.strokes);
  }
  move(event) {
    if (this.locked || this.pointer !== event.pointerId) return;
    event.preventDefault();
    if (this.activeShape) {
      this.strokes.at(-1).points = shapePoints(this.activeShape.kind, this.activeShape.start, this.point(event));
    } else {
      const samples = event.getCoalescedEvents?.();
      for (const sample of samples?.length ? samples : [event]) this.strokes.at(-1).points.push(this.point(sample));
    }
    this.render();
  }
  end(event) {
    if (this.pointer !== event.pointerId) return;
    if (this.activeShape && event.type === 'pointerup') this.move(event);
    this.finish();
  }
  finish() { this.pointer = null; this.activeShape = null; this.onChange(this.strokes); }
  selectColor(color) {
    if (this.locked) return;
    this.inkColor = color;
    if (this.erasing) this.selectTool(false);
    else this.color = color;
  }
  selectTool(erasing) {
    if (this.locked) return;
    this.erasing = erasing;
    this.shape = null;
    this.color = erasing ? '#ffffff' : this.inkColor;
    this.size = erasing ? this.eraserSize : this.brushSize;
  }
  toggleEraser() { this.selectTool(!this.erasing); }
  selectShape(shape) {
    if (this.locked || !['line','rectangle','ellipse'].includes(shape)) return;
    this.selectTool(false);
    this.shape = shape;
  }
  setSize(size) {
    if (this.locked) return;
    this.size = size;
    if (this.erasing) this.eraserSize = size;
    else this.brushSize = size;
  }
  undo() {
    if (this.locked) return;
    this.finish();
    if (this.strokes.length) this.redoStrokes.push(this.strokes.pop());
    this.render(); this.onChange(this.strokes);
  }
  redo() {
    if (this.locked || this.pointer !== null || !this.redoStrokes.length) return;
    this.strokes.push(this.redoStrokes.pop());
    this.render(); this.onChange(this.strokes);
  }
  clear() { if (!this.locked) { this.finish(); this.redoStrokes.push(...this.strokes.slice().reverse()); this.strokes.length = 0; this.render(); this.onChange(this.strokes); } }
  hasInk() { return this.strokes.some(stroke => stroke.color.toLowerCase() !== '#ffffff' && stroke.points.length); }
  render() { paint(this.canvas, this.strokes); }
  destroy() { this.finish(); this.observer.disconnect(); this.abort.abort(); }
}
