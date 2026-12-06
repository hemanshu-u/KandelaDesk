import { useEffect, useRef, useState } from 'react';

interface DragBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Shared 60/120Hz rAF-coalesced floating toolbar grip drag hook.
 * Mutates `translate3d` directly during pointer move with zero React re-renders,
 * then commits the settled `{ x, y }` offset once on release.
 */
export function useFloatingBarDrag(params: {
  bounds: DragBounds;
  initialOffset?: { x: number; y: number };
  onCommitOffset?: (offset: { x: number; y: number }) => void;
}) {
  const { bounds, initialOffset, onCommitOffset } = params;
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>(
    () => initialOffset ?? { x: 0, y: 0 },
  );
  const barRef = useRef<HTMLDivElement | null>(null);
  const dragOffsetRef = useRef(dragOffset);
  const boundsRef = useRef(bounds);
  const commitCbRef = useRef(onCommitOffset);
  const dragStartRef = useRef<{ ptrX: number; ptrY: number; origX: number; origY: number } | null>(
    null,
  );
  const dragLatestRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRafRef = useRef<number | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    dragOffsetRef.current = dragOffset;
  }, [dragOffset]);

  useEffect(() => {
    boundsRef.current = bounds;
  }, [bounds]);

  useEffect(() => {
    commitCbRef.current = onCommitOffset;
  }, [onCommitOffset]);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const startDrag = (clientX: number, clientY: number) => {
    cleanupRef.current?.();
    const orig = dragOffsetRef.current;
    dragStartRef.current = { ptrX: clientX, ptrY: clientY, origX: orig.x, origY: orig.y };
    dragLatestRef.current = orig;

    const applyTransform = () => {
      dragRafRef.current = null;
      const el = barRef.current;
      if (!el) return;
      const { x, y } = dragLatestRef.current;
      el.style.transform = x !== 0 || y !== 0 ? `translate3d(${x}px, ${y}px, 0)` : '';
    };

    const onMove = (ev: PointerEvent) => {
      const ds = dragStartRef.current;
      if (!ds) return;
      const b = boundsRef.current;
      dragLatestRef.current = {
        x: Math.max(b.minX, Math.min(b.maxX, ds.origX + (ev.clientX - ds.ptrX))),
        y: Math.max(b.minY, Math.min(b.maxY, ds.origY + (ev.clientY - ds.ptrY))),
      };
      if (dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(applyTransform);
      }
    };

    const stopDrag = () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      const finalOffset = { ...dragLatestRef.current };
      setDragOffset(finalOffset);
      commitCbRef.current?.(finalOffset);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stopDrag);
    window.addEventListener('pointercancel', stopDrag);
    cleanupRef.current = () => {
      dragStartRef.current = null;
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stopDrag);
      window.removeEventListener('pointercancel', stopDrag);
    };
  };

  const resetOffset = () => {
    const zero = { x: 0, y: 0 };
    if (barRef.current) {
      barRef.current.style.transform = '';
    }
    setDragOffset(zero);
    commitCbRef.current?.(zero);
  };

  const transformStyle =
    dragOffset.x !== 0 || dragOffset.y !== 0
      ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)` }
      : undefined;

  return {
    barRef,
    transformStyle,
    startDrag,
    resetOffset,
  };
}
