/**
 * Quick command form (electerm quick-commands-form-elem.jsx and
 * quick-commands-list-form.jsx): name, steps, labels. Used by settings, the
 * bookmark form and "save recording".
 */
import { useRef, useState } from 'react'
import ShortcutEdit from '../setting/shortcut-edit'
import { isShortcutTaken } from '../../common/shortcuts'
import { Button, Checkbox, Form, Input, InputNumber, Select, Tooltip, message } from 'antd'
import {
  DeleteOutlined, EyeInvisibleOutlined, EyeOutlined, HolderOutlined, PlusOutlined,
  VerticalAlignBottomOutlined, VerticalAlignTopOutlined
} from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { defaultWaitTimeout, keyOptions, maxStepNameLength, stepSendsEnter, defaultStepDelay, type SavedStep } from '../../terminal/automation'
import { templates } from '../../store/quick-commands'
import { EditorActions } from '../setting/list-editor'
import type { QuickCommand } from '../../types'

const keySelectOptions = keyOptions.map(k => ({ value: k, label: k }))

export function newStep (type: SavedStep['type'] = 'command'): SavedStep {
  if (type === 'key') return { id: uid(), type, key: 'Enter', repeat: 1, delay: 0 }
  if (type === 'wait') return { id: uid(), type, text: '', timeout: defaultWaitTimeout, delay: 0 }
  if (type === 'prompt') return { id: uid(), type, text: '', hidden: true, enter: true, delay: 0 }
  return { id: uid(), type: 'command', command: '', enter: true, delay: 0 }
}

/** old shapes (one `command`, steps without type) become typed steps */
function initialValues (data: Partial<QuickCommand>) {
  let commands = data.commands
  // a new command starts with one command step to fill in
  if (!commands || !commands.length) {
    commands = [{ command: data.command || '', id: uid(), delay: data.command ? defaultStepDelay : 0 }]
  }
  return {
    name: data.name,
    labels: data.labels || [],
    shortcut: data.shortcut || '',
    commands: commands.map(s => !s.type || s.type === 'command' ? { ...s, type: 'command', enter: stepSendsEnter(s, data) } : { ...s })
  }
}

function HideToggle ({ value, onChange }: { value?: boolean, onChange?: (v: boolean) => void }) {
  const hidden = value !== false
  return (
    <Tooltip title={hidden ? t('hide') : t('show')}>
      <Button type='text' icon={hidden ? <EyeInvisibleOutlined /> : <EyeOutlined />} onClick={() => onChange?.(!hidden)} />
    </Tooltip>
  )
}

function StepRow ({ name, index, add, remove, move, drag }: {
  name: number
  index: number
  add: (v: SavedStep, i: number) => void
  remove: (i: number) => void
  move: (from: number, to: number) => void
  drag: React.RefObject<number | null>
}) {
  const form = Form.useFormInstance()
  const type = Form.useWatch(['commands', name, 'type'], form)
  const typeOptions = [
    { value: 'command', label: t('command') },
    { value: 'key', label: t('key') },
    { value: 'wait', label: t('waitForText') },
    { value: 'prompt', label: t('askForInput') }
  ]
  function onTypeChange (v: SavedStep['type']) {
    const step = form.getFieldValue(['commands', name]) || {}
    form.setFieldValue(['commands', name], { ...newStep(v), id: step.id || uid(), name: step.name, delay: step.delay })
  }
  const value = type === 'key'
    ? <Form.Item name={[name, 'key']} noStyle><Select showSearch options={keySelectOptions} className='width-100' /></Form.Item>
    : type === 'wait'
      ? <Form.Item name={[name, 'text']} noStyle><Input placeholder={t('waitForText')} spellCheck={false} /></Form.Item>
      : type === 'prompt'
        ? (
          <div className='qm-step-prompt'>
            <Form.Item name={[name, 'text']} noStyle><Input placeholder={t('askForInput')} spellCheck={false} /></Form.Item>
            <Form.Item name={[name, 'hidden']} noStyle><HideToggle /></Form.Item>
          </div>
          )
        : <Form.Item name={[name, 'command']} noStyle><Input.TextArea autoSize={{ minRows: 1 }} placeholder='e.g. df -h' aria-label={t('command')} spellCheck={false} /></Form.Item>
  const option = type === 'key'
    ? <Tooltip title={t('repeat')}><Form.Item name={[name, 'repeat']} noStyle><InputNumber min={1} max={100} prefix='×' className='width-100' /></Form.Item></Tooltip>
    : type === 'wait'
      ? <Tooltip title={t('waitTimeout')}><Form.Item name={[name, 'timeout']} noStyle><InputNumber min={0} max={86400} placeholder={String(defaultWaitTimeout)} suffix='s' className='width-100' /></Form.Item></Tooltip>
      : <Form.Item name={[name, 'enter']} valuePropName='checked' noStyle><Checkbox>{t('enter')}</Checkbox></Form.Item>
  return (
    <div
      className='qm-step-row'
      onDragOver={e => { if (drag.current !== null) e.preventDefault() }}
      onDrop={e => {
        e.preventDefault()
        if (drag.current !== null && drag.current !== index) move(drag.current, index)
        drag.current = null
      }}
    >
      <span className='qm-step-drag' draggable onDragStart={e => { drag.current = index; e.dataTransfer.effectAllowed = 'move' }}>
        <HolderOutlined />
      </span>
      <span className='qm-step-index'>{index + 1}</span>
      <Form.Item name={[name, 'type']} noStyle>
        <Select className='qm-step-type' aria-label={t('type')} options={typeOptions} onChange={onTypeChange} popupMatchSelectWidth={false} />
      </Form.Item>
      <div className='qm-step-value'>{value}</div>
      <Form.Item name={[name, 'name']} noStyle>
        <Input placeholder={t('stepNameOptional')} aria-label={t('name')} className='qm-step-name' maxLength={maxStepNameLength} />
      </Form.Item>
      <div className='qm-step-meta'>
        <div className='qm-step-option'>{option}</div>
        <label className='qm-step-delay-wrap'>
          <span>{t('delay')}</span>
          <Form.Item name={[name, 'delay']} noStyle>
            <InputNumber min={0} max={3600000} step={100} placeholder='0' suffix='ms' aria-label={`${t('delay')} (ms)`} className='qm-step-delay' />
          </Form.Item>
        </label>
      </div>
      <span className='qm-step-ops'>
        <Button size='small' type='text' icon={<VerticalAlignTopOutlined />} title={t('insertAbove')} aria-label={t('insertAbove')} onClick={() => add(newStep(), index)} />
        <Button size='small' type='text' icon={<VerticalAlignBottomOutlined />} title={t('insertBelow')} aria-label={t('insertBelow')} onClick={() => add(newStep(), index + 1)} />
        <Button size='small' type='text' danger icon={<DeleteOutlined />} title={t('del')} aria-label={t('del')} onClick={() => remove(name)} />
      </span>
    </div>
  )
}

export type QuickCommandValues = Pick<QuickCommand, 'name' | 'labels' | 'commands' | 'shortcut'> & { inputOnly: false }

export default function QuickCommandForm ({ formData, onSave, requireCommand, labelOptions = [], children }: {
  formData: Partial<QuickCommand>
  onSave: (v: QuickCommandValues) => void
  requireCommand?: boolean
  labelOptions?: string[]
  children?: React.ReactNode
}) {
  const [form] = Form.useForm()
  const [initial] = useState(() => initialValues(formData))
  const drag = useRef<number | null>(null)
  const steps = Form.useWatch('commands', form) as SavedStep[] | undefined
  // the step text field edited last; templates go there, at its (kept) caret
  const lastStep = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null)
  function insertTemplate (text: string) {
    const el = lastStep.current
    if (!el || !el.isConnected) return void message.info(t('insertTemplateHint'))
    el.focus()
    document.execCommand('insertText', false, text)
  }
  return (
    <Form
      scrollToFirstError={{ focus: true, block: 'center' }}
      form={form} className='qm-form' requiredMark={false} initialValues={initial} labelAlign='left' colon={false} labelCol={{ flex: '176px' }} wrapperCol={{ flex: '1' }} labelWrap
      onFinish={v => onSave(structuredClone({ ...v, inputOnly: false }))}
    >
      <Form.Item label={t('name')} name='name' rules={[{ max: 60, message: '60 chars max' }, { required: true, message: 'Name required' }]}>
        <Input autoFocus={!!formData.id} placeholder='e.g. Restart app' />
      </Form.Item>
      <Form.Item label={t('steps')}>
        <div onFocus={e => { if (e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && e.target.type === 'text')) lastStep.current = e.target }}>
        <Form.List
          name='commands'
          rules={[{
            async validator (_, steps: SavedStep[] = []) {
              if (requireCommand && !steps.length) throw new Error(t('required'))
              for (const s of steps) {
                if ((s.type === 'wait' && !s.text?.trim()) || (requireCommand && s.type === 'command' && !s.command)) throw new Error(t('required'))
              }
            }
          }]}
        >
          {(fields, { add, remove, move }, { errors }) => (
            <>
              {fields.length > 0 && <div className='qm-steps'>{fields.map((f, i) => <StepRow key={f.key} name={f.name} index={i} add={add} remove={remove} move={move} drag={drag} />)}</div>}
              {(() => {
                const adders = (
                  <div className='qm-step-add'>
                    {fields.length > 0 && <b className='qm-row-label'>{t('addStep')}</b>}
                    {(['command', 'key', 'wait', 'prompt'] as const).map(type => (
                      <Button key={type} size='small' type={fields.length ? 'text' : 'default'} icon={<PlusOutlined />} onClick={() => add(newStep(type))}>
                        {t({ command: 'command', key: 'key', wait: 'waitForText', prompt: 'askForInput' }[type])}
                      </Button>
                    ))}
                  </div>
                )
                return fields.length ? adders : <div className='qm-steps-empty'>{t('addStepHint')}{adders}</div>
              })()}
              <Form.ErrorList errors={errors} />
            </>
          )}
        </Form.List>
          {!!steps?.length && <p className='qm-templates'>
            <b className='qm-row-label'>{t('insertTemplateLabel')}</b>
            {templates.map(x => (
              <Tooltip key={x} title={t('insertTemplate')}>
                {/* mousedown keeps focus in the step being edited; insertText goes through its onChange */}
                <button type='button' className='qm-template' onMouseDown={e => e.preventDefault()} onClick={() => insertTemplate(`{{${x}}}`)}>{`{{${x}}}`}</button>
              </Tooltip>
            ))}
          </p>}
        </div>
      </Form.Item>
      <Form.Item name='labels' label={t('labels')}>
        <Select mode='tags' placeholder={t('labelsHint')} options={labelOptions.map(l => ({ value: l }))} />
      </Form.Item>
      <Form.Item name='shortcut' label={t('shortcutSingle')}>
        <ShortcutEdit clearable isTaken={c => isShortcutTaken(c, { commandId: formData.id })} />
      </Form.Item>
      <EditorActions>
        {children}
        <Button type='primary' onClick={() => form.submit()}>{t('save')}</Button>
      </EditorActions>
    </Form>
  )
}
