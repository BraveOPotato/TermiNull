/**
 * Brand logos for bookmarks and folders, from simple-icons (CC0). Only the
 * icons listed here are bundled; a bookmark stores the slug.
 */
import { useState } from 'react'
import { Button, Input, Popover, Space } from 'antd'
import {
  ApiOutlined, BranchesOutlined, CloseOutlined, CloudOutlined, CloudServerOutlined, CodeOutlined, DatabaseOutlined,
  DesktopOutlined, GlobalOutlined, SearchOutlined
} from '@ant-design/icons'
import {
  siUbuntu, siRedhat, siDebian, siFedora, siCentos, siRockylinux, siAlmalinux, siArchlinux, siLinuxmint,
  siOpensuse, siSuse, siGentoo, siKalilinux, siAlpinelinux, siNixos, siManjaro, siRaspberrypi, siLinux,
  siElementary, siPopos, siZorin, siEndeavouros, siVoidlinux, siSlackware, siMxlinux, siDeepin, siKubuntu,
  siXubuntu, siLubuntu, siGarudalinux, siParrotsecurity, siTails, siQubesos,
  siFreebsd, siOpenbsd, siNetbsd, siMacos, siApple, siAndroid,
  siGooglecloud, siDigitalocean, siHetzner, siVultr, siOvh, siCloudflare,
  siDocker, siKubernetes, siPodman, siProxmox, siVmware, siVirtualbox, siTruenas, siUnraid, siSynology,
  siOpenwrt, siPfsense, siOpnsense, siMikrotik, siCisco, siUbiquiti, siWireguard, siOpenvpn, siTailscale, siZerotier,
  siNginx, siApache, siApachetomcat, siHaproxy, siTraefikproxy, siCaddy,
  siPostgresql, siMysql, siMariadb, siMongodb, siRedis, siElasticsearch, siSqlite,
  siGit, siGitlab, siGithub, siJenkins, siAnsible, siTerraform, siGrafana, siPrometheus, siHomeassistant,
  siGnubash, siTmux, siVim, siNodedotjs, siPython, siGo, siRust, siOpenjdk, siPhp, siRuby,
  siArduino, siEspressif, siNvidia, siIntel, siAmd,
  type SimpleIcon
} from 'simple-icons'
import { isColorDark } from '../../common/themes'
import { t } from '../../common/i18n'

/** a logo in the text color, for the category bar */
const Mono = ({ i }: { i: SimpleIcon }) => (
  <svg className='anticon' viewBox='0 0 24 24' width='1em' height='1em' fill='currentColor' aria-hidden='true'><path d={i.path} /></svg>
)

const groups: [string, React.ReactNode, SimpleIcon[]][] = [
  ['Linux', <Mono i={siLinux} />, [siUbuntu, siRedhat, siDebian, siFedora, siCentos, siRockylinux, siAlmalinux, siArchlinux, siLinuxmint,
    siOpensuse, siSuse, siGentoo, siKalilinux, siAlpinelinux, siNixos, siManjaro, siRaspberrypi, siLinux,
    siElementary, siPopos, siZorin, siEndeavouros, siVoidlinux, siSlackware, siMxlinux, siDeepin, siKubuntu,
    siXubuntu, siLubuntu, siGarudalinux, siParrotsecurity, siTails, siQubesos]],
  ['BSD / other OS', <DesktopOutlined />, [siFreebsd, siOpenbsd, siNetbsd, siMacos, siApple, siAndroid]],
  ['Cloud', <CloudOutlined />, [siGooglecloud, siDigitalocean, siHetzner, siVultr, siOvh, siCloudflare]],
  ['Virtualization / NAS', <CloudServerOutlined />, [siDocker, siKubernetes, siPodman, siProxmox, siVmware, siVirtualbox, siTruenas, siUnraid, siSynology]],
  ['Network', <ApiOutlined />, [siOpenwrt, siPfsense, siOpnsense, siMikrotik, siCisco, siUbiquiti, siWireguard, siOpenvpn, siTailscale, siZerotier]],
  ['Web servers', <GlobalOutlined />, [siNginx, siApache, siApachetomcat, siHaproxy, siTraefikproxy, siCaddy]],
  ['Databases', <DatabaseOutlined />, [siPostgresql, siMysql, siMariadb, siMongodb, siRedis, siElasticsearch, siSqlite]],
  ['DevOps', <BranchesOutlined />, [siGit, siGitlab, siGithub, siJenkins, siAnsible, siTerraform, siGrafana, siPrometheus, siHomeassistant]],
  ['Dev / hardware', <CodeOutlined />, [siGnubash, siTmux, siVim, siNodedotjs, siPython, siGo, siRust, siOpenjdk, siPhp, siRuby,
    siArduino, siEspressif, siNvidia, siIntel, siAmd]]
]

const bySlug = new Map(groups.flatMap(([, , list]) => list.map(i => [i.slug, i])))

/** a stored slug as its logo, in brand color (near-black logos take the text color so they show on dark themes) */
export function BrandIcon ({ name, className = 'brand-icon' }: { name?: string, className?: string }) {
  const i = name ? bySlug.get(name) : undefined
  if (!i) return null
  return (
    <svg className={className} viewBox='0 0 24 24' width='1em' height='1em' fill={isColorDark('#' + i.hex, 50) ? 'currentColor' : '#' + i.hex} aria-label={i.title} role='img'>
      <path d={i.path} />
    </svg>
  )
}

/** emoji-picker style: search, category bar, then that category's logos */
export function BrandIconSelect ({ value, onChange }: { value?: string, onChange?: (v?: string) => void }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [cat, setCat] = useState(0)
  const current = value ? bySlug.get(value) : undefined
  const keyword = q.trim().toLowerCase()
  const shown = keyword
    ? [...bySlug.values()].filter(i => i.title.toLowerCase().includes(keyword) || i.slug.includes(keyword))
    : groups[cat][2]
  const onOpenChange = (o: boolean) => {
    setOpen(o)
    if (!o) return
    setQ('')
    // start on the chosen logo's category
    const found = groups.findIndex(([, , list]) => list.some(i => i.slug === value))
    if (found >= 0) setCat(found)
  }
  const pick = (v?: string) => { onChange?.(v); setOpen(false) }
  const panel = (
    <div className='icon-picker'>
      <Input size='small' autoFocus allowClear prefix={<SearchOutlined />} placeholder={t('search')} aria-label={t('search')} value={q} onChange={e => setQ(e.target.value)} />
      <div className='icon-picker-cats' role='tablist'>
        {groups.map(([name, icon], n) => (
          <button key={name} type='button' role='tab' title={name} aria-label={name} aria-selected={!keyword && n === cat}
            onClick={() => { setCat(n); setQ('') }}>{icon}</button>
        ))}
      </div>
      <div className='icon-picker-title'>{keyword ? `${t('search')} · ${shown.length}` : groups[cat][0]}</div>
      <div className='icon-picker-grid' role='listbox' aria-label={t('icon')}>
        {shown.map(i => (
          <button key={i.slug} type='button' role='option' title={i.title} aria-label={i.title} aria-selected={i.slug === value}
            onClick={() => pick(i.slug)}><BrandIcon name={i.slug} /></button>
        ))}
      </div>
    </div>
  )
  return (
    <Space.Compact>
      <Popover content={panel} trigger='click' placement='bottomLeft' open={open} onOpenChange={onOpenChange} arrow={false}>
        <Button aria-label={t('icon')} aria-haspopup='dialog' className='icon-picker-trigger'>
          {current ? <span className='brand-icon-option'><BrandIcon name={value} />{current.title}</span> : <span className='color-dark'>{t('none')}</span>}
        </Button>
      </Popover>
      {current && <Button aria-label={t('del')} title={t('del')} icon={<CloseOutlined />} onClick={() => pick(undefined)} />}
    </Space.Compact>
  )
}
