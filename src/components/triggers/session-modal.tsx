/**
 * Footer trigger icon + popup (electerm footer renderTriggers and
 * trigger-session-modal.jsx). Global tab: switches change the saved on/off.
 * This-session tab: session-only switches for global rules, plus temporary
 * rules on the tab (not saved to the triggers db).
 */
import { Alert, Badge, Button, Empty, Modal, Tabs, Tag, message } from 'antd'
import { ApiOutlined, SettingOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { set, useStore } from '../../store'
import { editItem } from '../../store/data'
import { updateTab } from '../../store/tabs'
import { effectiveTriggers } from '../../store/triggers'
import { normalizeTrigger, validateTriggers } from '../../terminal/triggers'
import { openSetting } from '../setting/open'
import TriggerEditor, { TriggerRow } from './editor'

export default function Triggers () {
  const open = useStore(s => s.triggerSessionOpen)
  const tab = useStore(s => s.tabs.find(x => x.id === s.activeTabIds[s.currentBatch]))
  const globals = useStore(s => s.triggers)
  const count = effectiveTriggers(globals, tab).length
  const close = () => set({ triggerSessionOpen: false })
  const overrides = tab?.triggerOverrides || {}

  const globalList = (
    <div>
      <Alert type='info' showIcon className='mg1b' title='All predefined triggers. Switches change the global on/off default.' />
      {!globals.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description='No triggers yet — add one in Manage' />}
      {globals.map(x => (
        <TriggerRow
          key={x.id} trigger={x} checked={x.enabled !== false} extra={<Tag>{x.mode || 'cooldown'}</Tag>}
          onToggle={on => editItem('triggers', x.id, { enabled: on })}
        />
      ))}
      <div className='pd1t alignright'>
        <Button size='small' icon={<SettingOutlined />} onClick={() => { close(); openSetting('triggers') }}>{t('edit')}</Button>
      </div>
    </div>
  )

  const sessionList = tab && (
    <div>
      {!!globals.length && (
        <div className='mg1b'>
          <b>Predefined</b><span className='small muted mg1l'>Switches apply to this session only.</span>
          <div className='pd1t'>
            {globals.map(x => {
              const on = x.enabled !== false
              const overridden = x.id in overrides && overrides[x.id] !== on
              return (
                <TriggerRow
                  key={x.id} trigger={x} checked={x.id in overrides ? overrides[x.id] : on}
                  onToggle={v => updateTab(tab.id, { triggerOverrides: { ...overrides, [x.id]: v } })}
                  extra={<>{overridden && <span className='small muted'>{on ? 'global: on' : 'global: off'}</span>}<Tag>{x.mode || 'cooldown'}</Tag></>}
                />
              )
            })}
          </div>
        </div>
      )}
      <div className='mg1b'>
        <b>This session</b><span className='small muted mg1l'>Temporary rules are not saved to the triggers database.</span>
      </div>
      <TriggerEditor
        value={tab.triggers || []}
        onChange={next => {
          const list = next.map(normalizeTrigger)
          const errors = validateTriggers(list.filter(x => x.match.value || x.name))
          if (errors.length) message.error(errors[0])
          else updateTab(tab.id, { triggers: list })
        }}
      />
    </div>
  )

  return (
    <span className='footer-item'>
      <Badge count={count} size='small' offset={[-2, 2]}>
        <ApiOutlined className='pointer terminal-trigger-icon' aria-label={t('triggers')} title={t('triggers')} onClick={() => set({ triggerSessionOpen: true })} />
      </Badge>
      <Modal open={open} title={t('triggers')} onCancel={close} footer={null} width={680}>
        <Tabs
          items={[
            { key: 'predefined', label: `${t('global')} (${globals.length})`, children: globalList },
            ...(tab ? [{ key: 'session', label: `This session (${count})`, children: sessionList }] : [])
          ]}
        />
      </Modal>
    </span>
  )
}
