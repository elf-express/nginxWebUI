import { fileForm, upload } from '../../shared/http'

export const exportDataUrl = '/adminPage/export/dataExport'
export const exportLogUrl = '/adminPage/export/logExport'

export function importData(file: File): Promise<void> {
  return upload('/adminPage/export/dataImport', fileForm(file, { format: 'json' }))
}
