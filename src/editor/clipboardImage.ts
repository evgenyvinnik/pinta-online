import { makeCanvas } from './canvasUtils';
import { context2d } from './canvasContext';
import { normalizeSelectionBounds, translationTransform } from './geometry';
import { SELECTION_TOOLS, transformSelection } from './selectionGeometry';
import type { Point, Selection } from './types';

export interface ClipboardImage {
  canvas: HTMLCanvasElement;
  selection: Selection | null;
}

export function pastePlacement(image: ClipboardImage, destination: Selection | null, width: number, height: number) {
  const { canvas, selection } = image;
  if (selection) {
    const bounds = normalizeSelectionBounds(selection);
    // Copy clips pixels to the source canvas, but retains the complete selection path.
    const originX = Math.max(0, bounds.x);
    const originY = Math.max(0, bounds.y);
    const x = Math.min(originX, Math.max(0, width - canvas.width));
    const y = Math.min(originY, Math.max(0, height - canvas.height));
    return {
      x,
      y,
      selection: transformSelection(selection, translationTransform(x - originX, y - originY), width, height),
    };
  }

  const bounds = destination && normalizeSelectionBounds(destination);
  const x = bounds?.x ?? Math.round((width - canvas.width) / 2);
  const y = bounds?.y ?? Math.round((height - canvas.height) / 2);
  return {
    x,
    y,
    selection: {
      tool: 'rectangle-select' as const,
      start: { x, y },
      end: { x: x + canvas.width, y: y + canvas.height },
    },
  };
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// HTML supplies a standard second representation on browsers that do not support custom clipboard
// formats. Other editors can paste the same PNG, and another Pinta tab can recover the selection.
export async function clipboardHtml(png: Blob, selection: Selection) {
  const img = document.createElement('img');
  img.src = await dataUrl(png);
  img.alt = '';
  img.dataset.pintaSelection = JSON.stringify({
    tool: selection.tool,
    start: selection.start,
    end: selection.end,
    points: selection.points,
  });
  if (selection.mask) img.dataset.pintaMask = selection.mask.toDataURL('image/png');
  return new Blob([img.outerHTML], { type: 'text/html' });
}

function isPoint(value: unknown): value is Point {
  return (
    typeof value === 'object' &&
    value !== null &&
    'x' in value &&
    'y' in value &&
    typeof value.x === 'number' &&
    Number.isFinite(value.x) &&
    typeof value.y === 'number' &&
    Number.isFinite(value.y)
  );
}

export async function readClipboardSelection(html: string, width: number, height: number): Promise<Selection | null> {
  if (!html.includes('data-pinta-selection')) return null;
  try {
    // A template keeps clipboard markup inert, including remote image URLs. Only a local PNG
    // with matching dimensions can be used as a mask.
    const template = document.createElement('template');
    template.innerHTML = html;
    const img = template.content.querySelector<HTMLImageElement>('img[data-pinta-selection]');
    if (!img) return null;
    const { tool, start, end, points } = JSON.parse(img.dataset.pintaSelection!);
    if (
      !SELECTION_TOOLS.includes(tool) ||
      !isPoint(start) ||
      !isPoint(end) ||
      (points !== undefined && !(Array.isArray(points) && points.every(isPoint)))
    )
      return null;
    const selection: Selection = { tool, start, end, points };
    const bounds = normalizeSelectionBounds(selection);
    if (
      bounds.width + Math.min(0, bounds.x) < width ||
      bounds.height + Math.min(0, bounds.y) < height ||
      bounds.width > 16384 ||
      bounds.height > 16384
    )
      return null;
    const maskUrl = img.dataset.pintaMask;
    if (maskUrl) {
      const prefix = 'data:image/png;base64,';
      if (!maskUrl.startsWith(prefix)) return null;
      const header = Uint8Array.from(atob(maskUrl.slice(prefix.length, prefix.length + 32)), (c) => c.charCodeAt(0));
      const view = new DataView(header.buffer);
      if (
        view.getUint32(0) !== 0x89504e47 ||
        view.getUint32(12) !== 0x49484452 ||
        view.getUint32(16) !== bounds.width ||
        view.getUint32(20) !== bounds.height
      )
        return null;
      const mask = new Image();
      mask.src = maskUrl;
      await mask.decode();
      if (mask.naturalWidth !== bounds.width || mask.naturalHeight !== bounds.height) return null;
      selection.mask = makeCanvas(bounds.width, bounds.height);
      context2d(selection.mask).drawImage(mask, 0, 0);
    }
    return selection;
  } catch {
    // Optional metadata from another application must never prevent pasting its image.
    return null;
  }
}
