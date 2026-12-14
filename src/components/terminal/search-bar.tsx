import { useEffect, useState } from 'react'
import { Input, Tooltip } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined } from '@ant-design/icons'
import classnames from 'classnames'
import { t } from '../../common/i18n'
import { terminals } from './registry'

const decorations = {
  matchOverviewRuler: '#888',
  activeMatchColorOverviewRuler: '#ffff00',
  activeMatchBackground: '#ff9900'
}

export default function SearchBar ({ tabId, onClose }: { tabId: string, onClose: () => void }) {
  const [q, setQ] = useState('')
  const [opts, setOpts] = useState({ caseSensitive: false, wholeWord: false, regex: false })
  const [count, setCount] = useState({ index: -1, total: 0 })
  const h = terminals.get(tabId)

  useEffect(() => {
    const sub = h?.search.onDidChangeResults(r => setCount({ index: r.resultIndex, total: r.resultCount }))
    return () => { sub?.dispose(); h?.search.clearDecorations() }
  }, [])

  const find = (dir: 1 | -1, query = q, o = opts) => {
    if (!h || !query) return
    const so = { ...o, decorations }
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
        onChange={e => { setQ(e.target.value); find(1, e.target.value) }}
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
