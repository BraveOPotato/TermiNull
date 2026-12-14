import { Modal } from 'antd'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { get } from '../store'
import { t } from './i18n'

/** Close the window, asking first when `confirmBeforeExit` is on. */
export function confirmExit () {
  const w = getCurrentWindow()
  if (!get().config.confirmBeforeExit) return w.close()
  Modal.confirm({ title: t('confirmBeforeExit') + '?', onOk: () => w.close() })
}
