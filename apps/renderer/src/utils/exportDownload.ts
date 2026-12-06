import type { KandelaDesktopBridge } from '@kandeladesk/shared-types';

export async function saveTextReport(
  bridge: KandelaDesktopBridge | undefined,
  defaultName: string,
  content: string,
  format: 'json' | 'csv',
): Promise<{ ok: boolean; path?: string; exportsCopyPath?: string; error?: string }> {
  const filters =
    format === 'csv'
      ? [{ name: 'CSV Report', extensions: ['csv'] }]
      : [{ name: 'JSON Report', extensions: ['json'] }];

  if (bridge && typeof bridge.saveExportFile === 'function') {
    return bridge.saveExportFile(defaultName, content, filters);
  }

  const blob = new Blob([content], {
    type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = defaultName;
  anchor.click();
  URL.revokeObjectURL(url);
  return { ok: true, path: defaultName };
}
