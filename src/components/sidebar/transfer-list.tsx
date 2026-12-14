/** Floating list of file transfers with progress, speed and cancel. */
import { useState } from 'react'
import { Button, Progress } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined } from '@ant-design/icons'
import { t } from '../../common/i18n'
import { set, useStore } from '../../store'
import { cancelTransfer, clearFinishedTransfers } from '../../store/transfers'
import { fileSize, speed } from '../sftp/fs-utils'
import TransferHistory from './transfer-history'

export default function TransferList () {
  const transfers = useStore(s => s.transfers)
  const [history, setHistory] = useState(false)
  return (
    <div className='transfer-list'>
      <div className='sidebar-panel-header'>
        <b>{t('transfer')}</b>
        <span>
          <Button size='small' onClick={() => setHistory(true)}>{t('transferHistory')}</Button>
          <Button size='small' className='mg1l' onClick={clearFinishedTransfers}>{t('clear')}</Button>
          <CloseOutlined className='pointer mg1l' onClick={() => set({ transferListOpen: false })} />
        </span>
      </div>
      <div className='transfer-list-body'>
        {[...transfers].reverse().map(tr => {
          const pct = tr.total ? Math.floor(tr.transferred / tr.total * 100) : (tr.status === 'done' ? 100 : 0)
          const status = tr.status === 'error' ? 'exception' : tr.status === 'done' ? 'success' : tr.status === 'running' ? 'active' : 'normal'
          return (
            <div key={tr.id} className='transfer-item' title={`${tr.fromPath} → ${tr.toPath}${tr.error ? '\n' + tr.error : ''}`}>
              <div className='transfer-item-title'>
                {tr.typeTo === 'remote' ? <ArrowUpOutlined /> : <ArrowDownOutlined />}
                <span className='mg1l'>{tr.title}</span>
                {(tr.status === 'running' || tr.status === 'pending') &&
                  <CloseOutlined className='pointer fright' onClick={() => cancelTransfer(tr.id)} />}
              </div>
              <Progress percent={pct} size='small' status={status} />
              <div className='color-dark font12'>
                {tr.status === 'running' && `${fileSize(tr.transferred)} / ${fileSize(tr.total)} ${speed(tr.transferred, Date.now() - tr.startTime)}`}
                {tr.status === 'error' && tr.error}
                {tr.status === 'cancelled' && t('cancel')}
              </div>
            </div>
          )
        })}
      </div>
      <TransferHistory open={history} onClose={() => setHistory(false)} />
    </div>
  )
}
