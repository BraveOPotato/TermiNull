/** Entry points into the settings modal, callable from anywhere. */
import { get, set, type SettingTab } from '../../store'

export function openSetting (tab: SettingTab = 'setting', itemId = '') {
  set({ setting: { open: true, tab, itemId }, openedSideBar: get().sideBarPinned ? get().openedSideBar : '' })
}

/** Open the bookmark form: edit `id`, or a new bookmark (in folder `groupId`) when omitted. */
export function openBookmarkForm (id = '', groupId?: string) {
  openSetting('bookmarks', id)
  set({ setting: { ...get().setting, groupId } })
}

/** Open a folder's settings: the defaults its bookmarks inherit. */
export function openFolderSettings (gid: string) {
  openSetting('bookmarks', 'g:' + gid)
}

export function closeSetting () {
  set({ setting: { ...get().setting, open: false } })
}
