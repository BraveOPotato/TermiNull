/** App shell: sidebar | split layout | footer, plus the settings panel. */
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { listenFileDrops } from './terminal/file-drop'
import { App as AntApp, ConfigProvider, theme as antTheme, type ThemeConfig } from 'antd'
import { FullscreenExitOutlined } from '@ant-design/icons'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import classnames from 'classnames'
import * as api from '../api'
import { isColorDark, mixColor } from '../common/themes'
import { handleShortcut } from '../common/shortcuts'
import { set, useStore } from '../store'
import { currentTheme } from '../store/data'
import SidebarView from './sidebar/sidebar'
import LayoutView from './layout/layout'
import FooterView from './footer/footer'
import SettingModalView from './setting/setting-modal'
import SuggestionsView from './terminal/suggestions'
import RightPanelView from './right-panel/right-panel'
import ShortcutBarView from './terminal/shortcut-bar'
import MonitorBarView, { useBarTab } from './remote-monitor/monitor-bar'
import { WorkspaceSaveModal as WorkspaceSaveModalView } from './tabs/layout-menu'

// The shell re-renders on sidebar / panel / fullscreen toggles; its regions
// take no props, so memo keeps those toggles from re-rendering every session.
const Sidebar = memo(SidebarView)
const Layout = memo(LayoutView)
const Footer = memo(FooterView)
const SettingModal = memo(SettingModalView)
const Suggestions = memo(SuggestionsView)
const RightPanel = memo(RightPanelView)
const ShortcutBar = memo(ShortcutBarView)
const MonitorBar = memo(MonitorBarView)
const WorkspaceSaveModal = memo(WorkspaceSaveModalView)
const sidebarWidthKey = 'left-sidebar-width'
const minSidebarWidth = 220
const clampSidebarWidth = (width: number, maxWidth: number) => Math.min(maxWidth, Math.max(minSidebarWidth, Math.round(width)))

/** antd theme for the whole app, derived from the UI theme colors */
function appTheme (ui: Record<string, string>): ThemeConfig {
  return {
    algorithm: isColorDark(ui.main) ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
    token: {
      colorPrimary: ui.primary, colorBgBase: ui.main, colorTextBase: ui.text, colorLink: ui.primary, colorTextPlaceholder: mixColor(ui.text, ui.main, 0.72), colorTextDescription: mixColor(ui.text, ui.main, 0.72),
      borderRadius: 6, borderRadiusSM: 4, fontSize: 13, controlHeight: 28, controlHeightSM: 24, controlHeightLG: 34,
      fontFamily: 'var(--font-ui)',
      // antd's 0.2s/0.3s defaults make popups feel sluggish in WebKitGTK
      motionDurationMid: '0.12s', motionDurationSlow: '0.18s',
      // popups open on the same snappy out-curve as the app's own motion (app.css --ease-out)
      motionEaseOutCirc: 'cubic-bezier(.16, 1, .3, 1)', motionEaseOut: 'cubic-bezier(.16, 1, .3, 1)',
      // popups/modals/menus use the theme's raised surface, not antd's generated (bluish) one
      colorBgElevated: ui['main-light']
    },
    components: {
      Tree: { nodeSelectedBg: 'transparent', titleHeight: 28 },
      Form: { itemMarginBottom: 14, verticalLabelPadding: '0 0 4px' },
      Tabs: { horizontalItemPadding: '10px 0', horizontalItemGutter: 24, itemSelectedColor: ui['text-light'], itemActiveColor: ui['text-light'], itemHoverColor: ui['text-light'] },
      Popover: { titleMinWidth: 160 }
    }
  }
}

// static Modal.confirm / message.* render outside the React tree; give them the same theme
ConfigProvider.config({
  holderRender: children => <ConfigProvider theme={appTheme(currentTheme().uiThemeConfig)}>{children}</ConfigProvider>
})

function settingsTheme (ui: Record<string, string>): ThemeConfig {
  const field = mixColor(ui['main-light'], ui.main, 0.35)
  const border = mixColor(ui.text, ui.main, 0.22)
  const hover = mixColor(ui.text, ui.main, 0.08)
  const selected = mixColor(ui.primary, ui.main, 0.16)
  const muted = mixColor(ui.text, ui.main, 0.76)
  const focus = mixColor(ui.primary, ui.main, 0.48)
  const input = { hoverBorderColor: focus, activeBorderColor: ui.primary, hoverBg: field, activeBg: field, activeShadow: `0 0 0 2px ${focus}` }
  return {
    token: { colorBgContainer: field, colorBorder: border, colorPrimaryHover: mixColor(ui.primary, ui['text-light'], 0.88), colorPrimaryActive: mixColor(ui.primary, ui['main-dark'], 0.82) },
    components: {
      Input: input,
      InputNumber: input,
      Select: { selectorBg: field, clearBg: field, hoverBorderColor: focus, activeBorderColor: ui.primary, activeOutlineColor: focus, optionActiveBg: hover, optionSelectedBg: selected, optionSelectedColor: ui['text-light'] },
      Button: {
        defaultBg: field, defaultBorderColor: border, defaultColor: ui.text,
        defaultHoverBg: hover, defaultHoverColor: ui['text-light'], defaultHoverBorderColor: focus,
        defaultActiveBg: selected, defaultActiveColor: ui['text-light'], defaultActiveBorderColor: ui.primary,
        textTextColor: muted, textTextHoverColor: ui['text-light'], textHoverBg: hover,
        primaryColor: 'var(--primary-contrast)', primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none',
        fontWeight: 500, paddingInline: 12
      },
      Segmented: { trackBg: mixColor(ui.text, ui.main, 0.07), trackPadding: 2, itemColor: muted, itemHoverColor: ui['text-light'], itemHoverBg: hover, itemSelectedBg: ui['main-light'], itemSelectedColor: ui['text-light'] },
      Tabs: { itemColor: muted, itemSelectedColor: ui['text-light'], itemActiveColor: ui['text-light'], itemHoverColor: ui['text-light'], inkBarColor: ui.primary },
      Switch: { colorTextQuaternary: mixColor(ui.text, ui.main, 0.32), colorTextTertiary: mixColor(ui.text, ui.main, 0.42), handleShadow: 'none' },
      Form: { itemMarginBottom: 12, labelColor: ui.text, verticalLabelPadding: '0 0 4px' }
    }
  }
}

export default function App () {
  useStore(s => s.config.theme)
  useStore(s => s.terminalThemes)
  const fullscreen = useStore(s => s.fullscreen)
  // an open side panel always makes room instead of covering the session
  const pinned = useStore(s => !!s.openedSideBar)
  const { zoom, useSystemTitleBar, customCss, opacity, debug, hotkey } = useStore(useShallow(s => {
    const { zoom, useSystemTitleBar, customCss, opacity, debug, hotkey } = s.config
    return { zoom, useSystemTitleBar, customCss, opacity, debug, hotkey }
  }))
  const ui = currentTheme().uiThemeConfig
  // a fresh theme object makes antd re-derive every component token; build them once per theme
  const theme = useMemo(() => appTheme(ui), [ui])
  const innerTheme = useMemo(() => settingsTheme(ui), [ui])
  // the panel always makes room, so it never hides terminal output
  const docked = useStore(s => s.rightPanelVisible)
  const rightWidth = useStore(s => s.rightPanelWidth)
  const [preferredSidebarWidth, setPreferredSidebarWidth] = useState(() =>
    parseInt(localStorage.getItem(sidebarWidthKey) || '', 10) || 288)
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const maxSidebarWidth = Math.max(minSidebarWidth, Math.min(
    1000, Math.floor(viewportWidth * 0.6), viewportWidth - (docked ? rightWidth : 0) - 240
  ))
  const sidebarWidth = clampSidebarWidth(preferredSidebarWidth, maxSidebarWidth)
  const monitorBar = !!useBarTab()

  const resizeSidebar = useCallback((width: number, commit = false) => {
    const next = clampSidebarWidth(width, maxSidebarWidth)
    setPreferredSidebarWidth(next)
    if (commit) localStorage.setItem(sidebarWidthKey, String(next))
  }, [maxSidebarWidth])

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // icon-only controls are role=button spans: Enter / Space activate them like buttons
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if ((e.key === 'Enter' || e.key === ' ') && el.getAttribute?.('role') === 'button' && el.tagName !== 'BUTTON') {
        e.preventDefault()
        el.click()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  // popups: Enter = OK (Esc = cancel is antd's own window listener)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
      const el = e.target as HTMLElement
      const wraps = [...document.querySelectorAll<HTMLElement>('.ant-modal-wrap')].filter(w => w.getClientRects().length)
      const wrap = wraps.find(w => w.contains(el)) ?? (el === document.body ? wraps.at(-1) : undefined)
      // fields that use Enter themselves: multiline text, buttons/links, open pickers, real forms
      if (!wrap || el.closest('textarea, button, a, [contenteditable=true], .ant-select, .ant-picker, .ant-cascader') || el.closest('form')?.querySelector('[type=submit]')) return
      const ok = wrap.querySelector<HTMLButtonElement>('.ant-modal-footer .ant-btn-primary, .ant-modal-confirm-btns .ant-btn-primary')
      if (!ok || ok.disabled || ok.classList.contains('ant-btn-loading')) return
      e.preventDefault()
      ok.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    window.addEventListener('keydown', handleShortcut, true)
    return () => window.removeEventListener('keydown', handleShortcut, true)
  }, [])
  useEffect(() => {
    const off = listenFileDrops()
    return () => { off.then(f => f()).catch(() => {}) }
  }, [])
  useEffect(() => { getCurrentWebview().setZoom(zoom).catch(() => {}) }, [zoom])
  useEffect(() => { getCurrentWindow().setDecorations(useSystemTitleBar).catch(() => {}) }, [useSystemTitleBar])
  // electerm opacity: the window is transparent, the page fades
  useEffect(() => {
    const see = opacity > 0 && opacity < 1
    document.documentElement.classList.toggle('see-through', see)
    document.getElementById('container')!.style.opacity = see ? String(opacity) : ''
  }, [opacity])
  useEffect(() => { api.setDebug(!!debug).catch(() => {}) }, [debug])
  // also covers hotkeys edited in the settings JSON; the backend ignores a repeat
  useEffect(() => { api.setHotkey(hotkey).catch(() => {}) }, [hotkey])

  return (
    <ConfigProvider theme={theme}>
      <AntApp
        className={classnames('app', { fullscreen, 'sidebar-pinned': pinned, 'right-panel-docked': docked, 'monitor-bar-on': monitorBar })}
        style={{ '--panel-width': sidebarWidth + 'px', '--right-panel-width': rightWidth + 'px' } as React.CSSProperties}
      >
        <Sidebar width={sidebarWidth} minWidth={minSidebarWidth} maxWidth={maxSidebarWidth} onResize={resizeSidebar} />
        <div className='main-area'>
          <Layout />
        </div>
        <MonitorBar />
        <Footer />
        <WorkspaceSaveModal />
        <RightPanel />
        <ShortcutBar />
        <ConfigProvider theme={innerTheme}>
          <SettingModal />
        </ConfigProvider>
        <Suggestions />
        {customCss && <style>{customCss.replace(/@import/gi, '#')}</style>}
        {fullscreen && (
          <FullscreenExitOutlined className='exit-fullscreen pointer' onClick={() => set({ fullscreen: false })} />
        )}
      </AntApp>
    </ConfigProvider>
  )
}
