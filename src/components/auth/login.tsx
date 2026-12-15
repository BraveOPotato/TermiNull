/** app lock screen shown before any data loads (electerm auth/login.jsx) */
import { useState } from 'react'
import { Button, ConfigProvider, Input, theme } from 'antd'
import terminullLogo from '../../assets/terminull-tn-monogram.svg'
import * as api from '../../api'
import { t } from '../../common/i18n'
import { applyUiTheme, builtinThemes } from '../../common/themes'

// config (and so the chosen theme) is locked too: use the default dark one
const ui = builtinThemes[0].uiThemeConfig

export default function Login ({ onUnlock }: { onUnlock: () => void }) {
  const [pass, setPass] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useState(() => applyUiTheme(ui))
  async function submit () {
    if (!pass || busy) return
    setBusy(true)
    const ok = await api.authUnlock(pass).catch(() => false)
    setBusy(false)
    if (ok) return onUnlock()
    setFailed(true)
    setPass('')
  }
  return (
    <ConfigProvider theme={{ algorithm: theme.darkAlgorithm, token: { colorPrimary: ui.primary, colorBgBase: ui.main, colorTextBase: ui.text, borderRadius: 3 } }}>
    <div className='login-wrap'>
      <div className='login-box'>
        <h1><img className='login-logo' src={terminullLogo} width={28} height={28} alt='' draggable={false} /> TermiNull</h1>
        <Input.Password
          id='login-password' autoFocus size='large' value={pass} placeholder={t('password')}
          status={failed ? 'error' : undefined}
          onChange={e => { setPass(e.target.value); setFailed(false) }} onPressEnter={submit}
        />
        {failed && <div className='color-error pd1t'>{t('loginFail')}</div>}
        <Button className='mg2t' type='primary' size='large' block loading={busy} onClick={submit}>{t('submit')}</Button>
      </div>
    </div>
    </ConfigProvider>
  )
}
