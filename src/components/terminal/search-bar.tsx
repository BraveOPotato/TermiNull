import { useEffect, useRef, useState } from 'react'
import { Input, Tooltip } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'
import type { TerminalSession } from '../../terminal/session'

const decorations = {
  matchOverviewRuler: '#888',
  activeMatchColorOverviewRuler: '#ffff00',
  activeMatchBackground: '#ff9900'
}

export default function SearchBar ({ session, onClose }: { session: TerminalSession, onClose: () => void }) {
  const [q, setQ] = useState('')
  const [opts, setOpts] = useState({ caseSensitive: false, wholeWord: false, regex: false })
  const [count, setCount] = useState({ index: -1, total: 0 })
  const h = session
  const typing = useRef(0)

  useEffect(() => {
    const sub = h?.search.onDidChangeResults(r => setCount({ index: r.resultIndex, total: r.resultCount }))
    return () => { clearTimeout(typing.current); sub?.dispose(); h?.search.clearDecorations() }
  }, [])

  // every find re-scans the whole scrollback and rebuilds up to 1000 match
  // highlights, so typing waits for a pause; `incremental` keeps the current
  // match while the query grows instead of jumping to the next one
  const find = (dir: 1 | -1, query = q, o = opts, incremental = false) => {
    clearTimeout(typing.current)
    if (!h) return
    if (!query) { h.search.clearDecorations(); setCount({ index: -1, total: 0 }); return }
    const so = { ...o, incremental, decorations }
    if (dir > 0) h.search.findNext(query, so)
    else h.search.findPrevious(query, so)
  }

  const toggle = (k: keyof typeof opts, label: string) => (
    <Tooltip title={k}>
      <span
        className={classnames('term-search-opt pointer', { active: opts[k] })}
        onClick={() => { const o = { ...opts, [k]: !opts[k] }; setOpts(o); find(1, q, o) }}
      >{label}</span>
    </Tooltip>
  )

  return (
    <div className='term-search'>
      <Input
        autoFocus
        size='small'
        value={q}
        placeholder={t('search')}
        onChange={e => {
          const v = e.target.value
          setQ(v)
          clearTimeout(typing.current)
          typing.current = window.setTimeout(() => find(1, v, opts, true), 150)
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') find(e.shiftKey ? -1 : 1)
          if (e.key === 'Escape') onClose()
        }}
        suffix={<span className='color-dark'>{count.total ? `${count.index + 1}/${count.total}` : ''}</span>}
      />
      {toggle('caseSensitive', 'Aa')}
      {toggle('wholeWord', 'ab')}
      {toggle('regex', '.*')}
      <ArrowUpOutlined className='pointer mg1x' onClick={() => find(-1)} />
      <ArrowDownOutlined className='pointer mg1x' onClick={() => find(1)} />
      <CloseOutlined className='pointer mg1x' onClick={onClose} />
    </div>
  )
}
