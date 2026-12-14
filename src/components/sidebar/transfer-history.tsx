/** finished transfers (electerm transfer-history-modal) */
import { Button, Modal, Table, Tag } from 'antd'
import { t } from '../../common/i18n'
import { useStore } from '../../store'
import { clearTransferHistory } from '../../store/transfers'
import { fileSize, formatTime } from '../sftp/fs-utils'
import type { TransferHistoryItem } from '../../types'

const by = (k: keyof TransferHistoryItem) => (a: TransferHistoryItem, b: TransferHistoryItem) => (a[k] ?? 0) > (b[k] ?? 0) ? 1 : -1
const path = (v: string) => <div className='history-file elli' title={v}>{v}</div>

export default function TransferHistory ({ open, onClose }: { open: boolean, onClose: () => void }) {
  const list = useStore(s => s.transferHistory)
  return (
    <Modal title={t('transferHistory')} open={open} onCancel={onClose} footer={null} width='90%'>
      <Button size='small' className='mg1b' onClick={clearTransferHistory}>{t('clear')}</Button>
      <Table
        size='small' rowKey='id' bordered dataSource={list} scroll={{ x: 1100 }}
        pagination={{ defaultPageSize: 10, showSizeChanger: true, pageSizeOptions: [5, 10, 20, 50, 100] }}
        columns={[
          { title: t('startTime'), dataIndex: 'startTime', sorter: by('startTime'), render: formatTime },
          { title: t('finishTime'), dataIndex: 'finishTime', sorter: by('finishTime'), render: formatTime },
          {
            title: t('type'),
            dataIndex: 'typeFrom',
            sorter: by('typeFrom'),
            render: (_, x) => <Tag color={x.status === 'done' ? 'success' : x.status === 'error' ? 'error' : 'default'} title={x.error}>{x.typeFrom} → {x.typeTo}</Tag>
          },
          { title: t('host'), dataIndex: 'host', sorter: by('host') },
          { title: t('fromPath'), dataIndex: 'fromPath', sorter: by('fromPath'), render: path },
          { title: t('toPath'), dataIndex: 'toPath', sorter: by('toPath'), render: path },
          { title: t('size'), dataIndex: 'size', sorter: by('size'), render: (v: number) => fileSize(v || 0) },
          { title: t('speed'), dataIndex: 'speed', sorter: by('speed'), render: (v: number) => fileSize(v || 0) + '/s' }
        ]}
      />
    </Modal>
  )
}
