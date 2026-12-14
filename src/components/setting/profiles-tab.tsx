/** Reusable credentials for ssh bookmarks (authType = profiles). */
import { useEffect } from 'react'
import { Button, Form, Input, message } from 'antd'
import { t } from '../../common/i18n'
import { uid } from '../../common/uid'
import { useStore } from '../../store'
import { addItem, delItems, editItem } from '../../store/data'
import ListEditor, { EditorActions } from './list-editor'
import type { Profile } from '../../types'

function ProfileForm ({ p, onSaved }: { p?: Profile, onSaved: (id: string) => void }) {
  const [form] = Form.useForm()
  useEffect(() => { form.resetFields(); form.setFieldsValue(p || {}) }, [p?.id])
  async function save () {
    const v = await form.validateFields()
    if (p) await editItem('profiles', p.id, v)
    else await addItem('profiles', { ...v, id: uid() })
    message.success(t('saved'))
    onSaved(p?.id || '')
  }
  return (
    <Form form={form} className='profile-form' labelAlign='start' colon={false} labelWrap labelCol={{ flex: '156px' }} wrapperCol={{ flex: '1' }}>
      <Form.Item name='name' label={t('name')} rules={[{ required: true }]}><Input /></Form.Item>
      <Form.Item name='username' label={t('username')}><Input /></Form.Item>
      <Form.Item name='password' label={t('password')}><Input.Password /></Form.Item>
      <Form.Item name='privateKey' label={t('privateKey')}><Input.TextArea rows={3} spellCheck={false} /></Form.Item>
      <Form.Item name='passphrase' label={t('passphrase')}><Input.Password /></Form.Item>
      <EditorActions>
        {p && <Button danger onClick={() => { delItems('profiles', [p.id]); onSaved('') }}>{t('del')}</Button>}
        <Button type='primary' onClick={save}>{t('save')}</Button>
      </EditorActions>
    </Form>
  )
}

export default function ProfilesTab ({ itemId, onSelect }: { itemId: string, onSelect: (id: string) => void }) {
  const items = useStore(s => s.profiles)
  return (
    <ListEditor items={items} selectedId={itemId} onSelect={onSelect} newLabel={t('newProfile')}>
      <ProfileForm p={items.find(x => x.id === itemId)} onSaved={onSelect} />
    </ListEditor>
  )
}
