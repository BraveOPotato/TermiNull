/** Bottom bar: command history, quick commands, batch input, active session info. */
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { Select, message } from 'antd'
import { BarChartOutlined } from '@ant-design/icons'
import { toggleRightPanel } from '../../store/right-panel'
import * as api from '../../api'
import encodes from '../../common/encodes'
import { tabTitle, updateTab } from '../../store/tabs'
import QuickCommandsButton from '../quick-commands/quick-commands'
import CmdHistory from './cmd-history'
import BatchInput from './batch-input'
import Triggers from '../triggers/session-modal'
import { QmPrompt, QmRecordStatus, QmRunInTabs, QmRunStatus } from '../quick-commands/status'

export default function Footer () {
  const tab = useStore(s => s.tabs.find(x => x.id === s.activeTabIds[s.currentBatch]))
  const infoOpen = useStore(s => s.rightPanelVisible && s.rightPanelTab === 'info')
  return (
    <div className='footer'>
      <QuickCommandsButton />
      <QmRunStatus />
      <QmRunInTabs />
      <QmRecordStatus />
      <QmPrompt />
      {tab && <BatchInput />}
      <span className='footer-spacer' />
      {tab?.status === 'success' && (
        <Select
          className='footer-encode' size='small' variant='borderless' popupMatchSelectWidth={false} showSearch
          placeholder={t('encode')} value={tab.encode || undefined}
          options={encodes.map(k => ({ value: k, label: k.toUpperCase() }))}
          onSelect={(encode: string) => {
            api.sessionSetEncoding(tab.id, encode).then(() => updateTab(tab.id, { encode })).catch(e => message.error(String(e)))
          }}
        />
      )}
      {tab && <CmdHistory />}
      <Triggers />
      {tab && (
        <button type='button' className={'footer-item footer-btn terminal-info-icon' + (infoOpen ? ' active' : '')} title={t('sessionInfo')} aria-label={t('sessionInfo')} aria-expanded={infoOpen} onClick={() => toggleRightPanel('info')}><BarChartOutlined /></button>
      )}
      {tab && (
        <span className='footer-item footer-status' title={tabTitle(tab)}>
          <span className={'status-dot status-' + tab.status} />
          <span className='footer-status-text'>{tabTitle(tab).toLowerCase().startsWith(t(tab.type).toLowerCase()) ? tabTitle(tab) : `${t(tab.type)} · ${tabTitle(tab)}`}</span>
        </span>
      )}
    </div>
  )
}
