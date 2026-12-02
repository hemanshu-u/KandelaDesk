import {
  useCallback,
  useMemo,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

export interface DockColumnDef {
  id: string;
  label: string;
  defaultWidth: number;
  align?: 'left' | 'right';
}

export interface BulkConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

/** Shared resizable-column width hook backed by layout preferences. */
export function useColumnWidths(
  tableKey: string,
  defs: readonly DockColumnDef[],
  storedWidths: Record<string, Record<string, number>>,
  onResizeColumn?: (tableKey: string, columnKey: string, widthPx: number) => void,
) {
  const tableMap = useMemo(() => storedWidths[tableKey] ?? {}, [storedWidths, tableKey]);

  const getWidth = useCallback(
    (colId: string, fallback: number): number => tableMap[colId] ?? fallback,
    [tableMap],
  );

  const startColumnResize = useCallback(
    (colId: string, currentWidth: number, e: ReactPointerEvent<HTMLSpanElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (!onResizeColumn) return;
      const startX = e.clientX;
      const onMove = (mv: PointerEvent) => {
        const next = Math.max(48, Math.min(480, Math.round(currentWidth + (mv.clientX - startX))));
        onResizeColumn(tableKey, colId, next);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [onResizeColumn, tableKey],
  );

  const totalMinWidth = defs.reduce((sum, col) => sum + getWidth(col.id, col.defaultWidth), 0);

  return { getWidth, startColumnResize, totalMinWidth };
}

/** Move focus cleanly up/down across interactive `<tr>` rows via ArrowUp / ArrowDown. */
export function handleTableRowArrowNav(e: KeyboardEvent<HTMLTableRowElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
  ) {
    return;
  }
  e.preventDefault();
  const row = e.currentTarget;
  const sibling = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
  if (sibling instanceof HTMLElement && sibling.getAttribute('tabIndex') !== null) {
    sibling.focus();
  }
}
