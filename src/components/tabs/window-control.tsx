import { getCurrentWindow } from '@tauri-apps/api/window'
import { BorderOutlined, CloseOutlined, MinusOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { confirmExit } from '../../common/exit'

export default function WindowControl () {
  const w = getCurrentWindow()
  return (
    <div className='window-controls'>
      <span className='window-control-minimize' title={t('minimize')} onClick={() => w.minimize()}><MinusOutlined /></span>
      <span className='window-control-maximize' title={t('maximize')} onClick={() => w.toggleMaximize()}><BorderOutlined /></span>
      <span className='window-control-close' title={t('close')} onClick={() => confirmExit()}><CloseOutlined /></span>
    </div>
  )
}
