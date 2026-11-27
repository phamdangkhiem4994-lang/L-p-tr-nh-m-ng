import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DrawingPad } from '../client/canvas.js';
import { validateDrawing } from '../server/game.js';

function pad() {
  const value = Object.create(DrawingPad.prototype);
  Object.assign(value, { strokes: [], redoStrokes: [], locked: false, pointer: null,
    color: '#302c38', inkColor: '#302c38', size: 5, brushSize: 5, eraserSize: 20, erasing: false, render() {}, onChange() {} });
  return value;
}
const stroke = color => ({ color, size: 5, points: [{ x: .5, y: .5 }] });

test('undo and redo preserve the order and content of strokes', () => {
  const p = pad(), first = stroke('#7149bd'), second = stroke('#468d79');
  p.strokes.push(first, second);
  p.undo(); p.undo();
  assert.deepEqual(p.strokes, []);
  p.redo(); p.redo();
  assert.deepEqual(p.strokes, [first, second]);
  assert.equal(p.hasInk(), true);
});
test('clear can be undone one stroke at a time', () => {
  const p = pad(), first = stroke('#7149bd'), second = stroke('#468d79');
  p.strokes.push(first, second);
  p.clear();
  assert.equal(p.hasInk(), false);
  p.redo(); p.redo();
  assert.deepEqual(p.strokes, [first, second]);
});
test('new drawing discards redo history', () => {
  const p = pad();
  p.strokes.push(stroke('#7149bd')); p.undo();
  p.canvas = { setPointerCapture() {} }; p.point = () => ({ x: .2, y: .3 });
  p.down({ button: 0, pointerId: 1, preventDefault() {} });
  assert.equal(p.redoStrokes.length, 0);
  p.end({ pointerId: 1 }); p.redo();
  assert.equal(p.strokes.length, 1);
});
test('submitted drawing cannot be changed by history commands', () => {
  const p = pad(); p.strokes.push(stroke('#7149bd')); p.undo();
  p.locked = true; p.redo(); assert.equal(p.strokes.length, 0);
  p.locked = false; p.redo(); p.locked = true; p.undo(); p.clear();
  assert.equal(p.strokes.length, 1);
});
test('eraser returns to the chosen ink color', () => {
  const p = pad(); p.selectColor('#7149bd'); p.toggleEraser();
  assert.equal(p.color, '#ffffff'); p.toggleEraser();
  assert.equal(p.color, '#7149bd');
  p.toggleEraser(); p.selectColor('#468d79');
  assert.equal(p.color, '#468d79');
});

test('custom white ink and eraser are separate tools with independent sizes', () => {
  const p = pad();
  p.selectColor('#ffffff');
  p.setSize(7);
  assert.equal(p.erasing, false);
  p.toggleEraser();
  assert.equal(p.erasing, true);
  assert.equal(p.size, 20);
  p.setSize(25);
  p.toggleEraser();
  assert.equal(p.erasing, false);
  assert.equal(p.color, '#ffffff');
  assert.equal(p.size, 7);
  p.toggleEraser();
  assert.equal(p.size, 25);
  p.selectColor('#12ab34');
  assert.equal(p.erasing, false);
  assert.equal(p.color, '#12ab34');
  assert.equal(p.size, 7);
  p.locked = true;
  p.toggleEraser(); p.selectColor('#123456'); p.setSize(1);
  assert.equal(p.color, '#12ab34');
  assert.equal(p.size, 7);
});

test('shape tools replace the preview during a drag and submit as ordinary valid strokes', () => {
  const p = pad();
  p.canvas = {setPointerCapture() {}};
  p.point = event => event.point;
  const pointer = (type, x, y) => ({type, button:0, pointerId:1, point:{x,y}, preventDefault() {}});
  for (const [shape, count] of [['line',2],['rectangle',5],['ellipse',49]]) {
    p.selectShape(shape);
    p.selectColor('#123456');
    assert.equal(p.shape, shape);
    p.down(pointer('pointerdown',.8,.7));
    p.move(pointer('pointermove',.2,.3));
    p.move(pointer('pointermove',.1,.2));
    p.end(pointer('pointerup',.1,.2));
    assert.equal(p.strokes.at(-1).points.length,count);
    assert.equal(p.strokes.at(-1).color,'#123456');
    if (shape !== 'line') assert.deepEqual(p.strokes.at(-1).points[0],p.strokes.at(-1).points.at(-1));
  }
  assert.equal(p.strokes.length,3);
  assert.deepEqual(validateDrawing(p.strokes),p.strokes);
  const ellipse=p.strokes.at(-1);
  p.undo(); assert.equal(p.strokes.length,2);
  p.redo(); assert.deepEqual(p.strokes.at(-1),ellipse);
  p.toggleEraser(); assert.equal(p.shape,null);
  p.selectShape('line'); assert.equal(p.erasing,false);
  p.locked=true; p.selectShape('rectangle'); assert.equal(p.shape,'line');
});
