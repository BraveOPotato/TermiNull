import { Button, Popover, Space } from 'antd'
import { openUrl } from '@tauri-apps/plugin-opener'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { checkUpdate, showCommandLineHelp } from '../../store/launch'

export default function About ({ children }: { children: React.ReactNode }) {
  const info = useStore(s => s.appInfo)
  const content = (
    <div className='about'>
      <h2>TermiNull</h2>
      <p>{t('version')}: {info.version}</p>
      <p>A Rust and Tauri fork of <a onClick={() => openUrl('https://github.com/electerm/electerm')}>Electerm</a>.</p>
      <p className='color-dark'>data: {info.dataDir}</p>
      <Space>
        <Button size='small' onClick={() => checkUpdate(true)}>{t('checkForUpdate')}</Button>
        <Button size='small' onClick={showCommandLineHelp}>{t('commandLineUsage')}</Button>
      </Space>
    </div>
  )
  return <Popover placement='rightBottom' trigger='click' content={content}>{children}</Popover>
}
