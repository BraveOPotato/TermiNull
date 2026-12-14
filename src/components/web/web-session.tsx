/**
 * A web tab (electerm web/web-session.jsx): address bar + the page.
 * ponytail: an iframe, as electerm's own web build does, so sites that refuse
 * framing (X-Frame-Options) show blank; "open in browser" covers them. A Tauri
 * child webview would lift that, at the cost of syncing its bounds with the DOM.
 * The frame is a remote origin, so Tauri gives it no IPC.
 */
import { useEffect, useState } from 'react'
import { Dropdown, Input, InputNumber, Tooltip, message } from 'antd'
import { EllipsisOutlined, GlobalOutlined, ReloadOutlined } from '@ant-design/icons'
import { openUrl } from '@tauri-apps/plugin-opener'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { t } from '../../common/i18n'
import { updateTab } from '../../store/tabs'
import type { Tab } from '../../types'

export const validWebUrl = (u?: string) => !!u && /^https?:\/\/[^\s]+$/i.test(u.trim())

export default function WebSession ({ tab }: { tab: Tab }) {
  const [zoom, setZoom] = useState(1)
  const [reload, setReload] = useState(0)
  const url = (tab.url || '').trim()
  useEffect(() => { updateTab(tab.id, { status: validWebUrl(url) ? 'success' : 'error' }) }, [url])
  return (
    <div className='web-session-wrap'>
      {!tab.hideAddressBar && (
        <div className='web-address-bar pd1'>
          <Tooltip title={<><h3>{tab.title}</h3><p>{tab.description}</p></>}>
            <Input
              value={url} readOnly className='web-url'
              onClick={() => writeText(url).then(() => message.success(t('copied')))}
              prefix={<ReloadOutlined className='pointer' onClick={e => { e.stopPropagation(); setReload(x => x + 1) }} />}
              suffix={
                <>
                  <GlobalOutlined className='pointer mg1r' title={t('openInBrowser')} onClick={e => { e.stopPropagation(); openUrl(url) }} />
                  <Dropdown
                    trigger={['click']}
                    menu={{
                      items: [{
                        key: 'zoom',
                        label: (
                          <div onClick={e => e.stopPropagation()}>
                            zoom <InputNumber size='small' min={25} max={500} step={10} value={Math.round(zoom * 100)} onChange={v => v && setZoom(v / 100)} suffix='%' />
                          </div>
                        )
                      }]
                    }}
                  >
                    <EllipsisOutlined className='pointer' onClick={e => e.stopPropagation()} />
                  </Dropdown>
                </>
              }
            />
          </Tooltip>
        </div>
      )}
      <div className='web-session-content'>
        {validWebUrl(url)
          ? (
            <iframe
              key={reload} src={url} title={tab.title || url} className='web-frame'
              style={{ zoom, width: `${100 / zoom}%`, height: `${100 / zoom}%` }}
              sandbox='allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads'
              referrerPolicy='no-referrer'
            />
            )
          : <div className='pd2'>URL: <b>{url}</b> not valid</div>}
      </div>
    </div>
  )
}
