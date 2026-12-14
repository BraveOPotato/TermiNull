/**
 * Footer parts of a quick command run (electerm qm-run-status, qm-record-status,
 * qm-prompt, qm-run-in-tabs): progress chip with stop, recording chip with
 * save/cancel, prompt-step questions, and the terminal picker.
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Checkbox, Input, Modal, message } from 'antd'
import { BorderOutlined, CheckOutlined, CloseOutlined, LoadingOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { set, useStore } from '../../store'
import { addItem } from '../../store/data'
import { tabTitle } from '../../store/tabs'
import {
  answerQmPrompt, currentQuickCommands, runQuickCommandItem, setQmPromptShared, stopQuickCommand,
  stopQuickCommandRecording, type QmPrompt as Prompt
} from '../../store/quick-commands'
import MultiTabRun from '../footer/multi-tab-run'
import QuickCommandForm from './form'

export function QmRunStatus () {
  const run = useStore(s => s.runningQuickCommands[s.activeTabIds[s.currentBatch]])
  if (!run) return null
  const progress = `${Math.min(run.index + 1, run.total)}/${run.total}`
  const waiting = run.waitFor ? `${t('waitForText')} "${run.waitFor}"` : run.asking ? t('askForInput') : ''
  return (
    <span className='footer-item qm-run-chip' title={waiting ? `${run.name}: ${waiting}` : run.name}>
      <LoadingOutlined className='mg1r' />
      <span className='elli qm-run-name'>{run.name}</span>
      <span className='mg1l'>{progress}</span>
      {waiting && <span className='mg1l elli qm-run-wait'>{waiting}</span>}
      {run.count > 1 && <span className='mg1l'>+{run.count - 1}</span>}
      <span className='pointer qm-run-stop mg1l' onClick={() => stopQuickCommand()}><BorderOutlined className='mg1r' />{t('stop')}</span>
    </span>
  )
}

export function QmRecordStatus () {
  const rec = useStore(s => s.qmRecording)
  const steps = useStore(s => s.qmRecordedSteps)
  const activeId = useStore(s => s.activeTabIds[s.currentBatch])
  const tab = useStore(s => rec && rec.tabId !== activeId ? s.tabs.find(x => x.id === rec.tabId) : undefined)
  const qms = useStore(s => s.quickCommands)
  if (steps) {
    const close = () => set({ qmRecordedSteps: null })
    return (
      <Modal open title={t('addQuickCommands')} onCancel={close} destroyOnHidden footer={null} width={800}>
        <QuickCommandForm
          formData={{ name: t('quickCommand'), commands: structuredClone(steps), labels: ['recorded'] }}
          labelOptions={[...new Set(qms.flatMap(x => x.labels || []))]}
          onSave={v => { addItem('quickCommands', { ...v, id: uid() }); message.success(t('saved')); close() }}
        />
      </Modal>
    )
  }
  if (!rec) return null
  return (
    <span className='footer-item qm-run-chip qm-rec-chip'>
      <span className='qm-rec-dot mg1r' />
      <span className='elli qm-run-name'>{tab ? `${t('recording')}: ${tabTitle(tab)}` : t('recording')}</span>
      <span className='mg1l'>{rec.count} {t('steps')}</span>
      <span className='pointer qm-rec-save mg1l' title={t('stopRecord')} onClick={() => stopQuickCommandRecording(true)}><CheckOutlined className='mg1r' />{t('save')}</span>
      <span className='pointer qm-rec-cancel mg1l' title={t('cancel')} onClick={() => stopQuickCommandRecording(false)}><CloseOutlined /></span>
    </span>
  )
}

function PromptForm ({ prompt }: { prompt: Prompt }) {
  const [value, setValue] = useState('')
  const I = prompt.hidden ? Input.Password : Input
  return (
    <Modal open title={prompt.name} width={400} maskClosable={false} onCancel={() => answerQmPrompt(prompt.id, null)} footer={null}>
      <div className='pd1y'>
        {prompt.tabTitle && <div className='pd1b qm-prompt-tab'>{prompt.tabTitle}</div>}
        <div className='pd1b'>{prompt.label || t('askForInput')}</div>
        <I
          value={value} onChange={e => setValue(e.target.value)} onPressEnter={() => answerQmPrompt(prompt.id, value)}
          autoFocus spellCheck={false} autoComplete='off' className='qm-prompt-input'
        />
        <div className='pd1t qm-prompt-footer'>
          {prompt.multi && (
            <Checkbox checked={prompt.shared} onChange={e => setQmPromptShared(prompt.id, e.target.checked)}>{t('broadcastInput')}</Checkbox>
          )}
          <Button onClick={() => answerQmPrompt(prompt.id, null)}>{t('cancel')}</Button>
          <Button type='primary' onClick={() => answerQmPrompt(prompt.id, value)}>{t('ok')}</Button>
        </div>
      </div>
    </Modal>
  )
}

/** one question at a time; a new form per question so no answer carries over */
export function QmPrompt () {
  const prompt = useStore(s => s.qmPrompts[0])
  return prompt ? createPortal(<PromptForm key={prompt.id} prompt={prompt} />, document.body) : null
}

export function QmRunInTabs () {
  const id = useStore(s => s.qmRunInTabsId)
  const qms = useStore(s => s.quickCommands)
  const tab = useStore(s => s.tabs.find(x => x.id === s.activeTabIds[s.currentBatch]))
  const qm = id ? currentQuickCommands(qms, tab).find(q => q.id === id) : undefined
  if (!qm) return null
  return (
    <MultiTabRun
      title={t('runInTerminals')}
      preview={<><b>{qm.name}</b><span className='mg1l'>({(qm.commands || []).length || 1} {t('steps')})</span></>}
      onRun={ids => runQuickCommandItem(qm.id, ids)}
      onClose={() => set({ qmRunInTabsId: '' })}
    />
  )
}
