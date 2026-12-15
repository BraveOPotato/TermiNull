/**
 * One trigger rule (electerm trigger-form.jsx). The form uses flat fields;
 * toTrigger / toValues convert to and from the rule shape.
 */
import { useEffect } from 'react'
import { Button, Dropdown, Form, Input, InputNumber, Radio, Select, Switch, type FormInstance } from 'antd'
import { CaretDownOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { triggerActionTypes, triggerMatchTypes, triggerModes, triggerPresets, type Trigger } from '../../terminal/triggers'

type Values = Record<string, unknown>

function toValues (x: Partial<Trigger>): Values {
  return {
    name: x.name || '',
    enabled: x.enabled !== false,
    matchType: x.match?.type || 'text',
    matchValue: x.match?.value || '',
    caseSensitive: !!x.match?.caseSensitive,
    actionType: x.action?.type || 'send',
    actionValue: x.action?.value || '',
    sendEnter: x.sendEnter !== false,
    mode: x.mode || 'cooldown',
    cooldownMs: x.cooldownMs ?? 500
  }
}

export function toTrigger (editing: Partial<Trigger>, v: Values): Trigger {
  return {
    ...editing,
    id: editing.id || uid(),
    name: v.name as string,
    enabled: v.enabled !== false,
    match: { type: v.matchType as Trigger['match']['type'], value: v.matchValue as string, caseSensitive: !!v.caseSensitive },
    action: { type: v.actionType as Trigger['action']['type'], value: v.actionType === 'notify' ? '' : (v.actionValue as string || '') },
    sendEnter: v.sendEnter !== false,
    mode: v.mode as Trigger['mode'],
    // kept while another mode is selected, so switching back doesn't lose it
    cooldownMs: (v.cooldownMs as number | null) ?? 500
  }
}

export default function TriggerForm ({ form, initial }: { form: FormInstance, initial: Partial<Trigger> }) {
  const actionType = Form.useWatch('actionType', form)
  const mode = Form.useWatch('mode', form)
  useEffect(() => {
    form.resetFields()
    form.setFieldsValue(toValues(initial))
  }, [form, initial])

  return (
    <Form form={form} layout='vertical' className='trigger-form'>
      <div className='trigger-form-tools pd1b alignright'>
        <Dropdown
          trigger={['click']}
          menu={{
            items: triggerPresets.map((p, i) => ({ key: String(i), label: p.name })),
            onClick: ({ key }) => form.setFieldsValue(toValues({ ...triggerPresets[Number(key)], enabled: true }))
          }}
        >
          <Button icon={<CaretDownOutlined />}>{t('presets')}</Button>
        </Dropdown>
      </div>
      <Form.Item className='trigger-form-title' name='name' label={t('title')} rules={[{ required: true, message: t('title') + ' required' }]}>
        <Input placeholder='Cisco --More-- auto pager' />
      </Form.Item>
      <Form.Item name='enabled' label={t('enabled')} valuePropName='checked'><Switch /></Form.Item>
      <Form.Item label='Match'>
        <div className='flex-gap'>
          <Form.Item name='matchType' noStyle>
            <Radio.Group options={triggerMatchTypes} optionType='button' buttonStyle='solid' size='small' />
          </Form.Item>
          <Form.Item name='matchValue' noStyle rules={[{ required: true, message: 'match required' }]}>
            <Input placeholder='--More-- or press any key.*' aria-label='match' />
          </Form.Item>
        </div>
      </Form.Item>
      <Form.Item name='caseSensitive' label='Case sensitive' valuePropName='checked'><Switch size='small' /></Form.Item>
      <Form.Item label='Action'>
        <div className='flex-gap'>
          <Form.Item name='actionType' noStyle>
            <Select style={{ width: 130 }} options={triggerActionTypes} />
          </Form.Item>
          <Form.Item name='actionValue' noStyle>
            <Input
              aria-label='action'
              placeholder={actionType === 'notify' ? 'Notify only (no send)' : 'space, y, \\r, \\x03, ^M'}
              disabled={actionType === 'notify'}
            />
          </Form.Item>
        </div>
      </Form.Item>
      <div className='flex-gap trigger-form-row'>
        <Form.Item name='sendEnter' label='Send Enter' valuePropName='checked'>
          <Switch size='small' disabled={actionType === 'notify'} />
        </Form.Item>
        <Form.Item name='mode' label={t('mode')}>
          <Select style={{ width: 190 }} options={triggerModes} />
        </Form.Item>
        <Form.Item name='cooldownMs' label='Cooldown (ms)'>
          <InputNumber min={0} max={600000} step={100} disabled={mode !== 'cooldown'} />
        </Form.Item>
      </div>
    </Form>
  )
}
