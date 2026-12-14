/**
 * Running, recording and answering quick commands (electerm
 * store/quick-command.js). Run state lives here; the store only gets what
 * the footer shows.
 */
import { message } from 'antd'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import { t } from '../common/i18n'
import { uid } from '../common/uid'
import { terminals } from '../components/terminal/registry'
import {
  createAskGroup, createOutputWatch, createRecorder, quickCommandSteps, runSteps,
  type Dialog, type SavedStep, type Step
} from '../components/terminal/automation'
import { editItem } from './data'
import { tabTitle } from './tabs'
import { get, set } from './index'
import type { QuickCommand, Tab } from '../types'

export interface QmRun { name: string, index: number, total: number, waitFor: string, asking: boolean, count: number }
export interface QmPrompt { id: string, name: string, label: string, hidden: boolean, multi: boolean, shared: boolean, tabTitle: string }

export const templates = ['clipboard', 'time', 'date']

async function parseTemplates (cmd: string) {
  if (!cmd.includes('{{')) return cmd
  if (cmd.includes('{{clipboard}}')) cmd = cmd.replaceAll('{{clipboard}}', await readText().catch(() => ''))
  return cmd.replaceAll('{{time}}', String(Date.now())).replaceAll('{{date}}', new Date().toLocaleDateString())
}

export const bookmarkCommandLabel = (c: { name?: string }, i: number) => c.name?.trim() || `${t('quickCommand')} ${i + 1}`

/** global quick commands plus the active tab's bookmark ones */
export function currentQuickCommands (quickCommands: QuickCommand[], tab?: Tab): QuickCommand[] {
  const own = (tab?.quickCommands || []).map((d, i) => ({ ...d, name: bookmarkCommandLabel(d, i), id: `tab-qm-${tab!.id}#${i}` }))
  return [...own, ...quickCommands]
}

// ---------- runs ----------

interface Entry { qm: QuickCommand, index: number, total: number, visible: boolean, waitFor: string, asking: boolean, stop: () => void }
const runs = new Map<string, Set<Entry>>()
/** a run shows in the footer only when it lasts longer than this */
const showRunAfter = 500

function publishRuns (tabId: string) {
  const visible = [...(runs.get(tabId) || [])].filter(r => r.visible)
  const next = { ...get().runningQuickCommands }
  const last = visible[visible.length - 1]
  if (last) next[tabId] = { name: last.qm.name, index: last.index, total: last.total, waitFor: last.waitFor, asking: last.asking, count: visible.length }
  else delete next[tabId]
  set({ runningQuickCommands: next })
}

// prompt dialogs waiting for the user, oldest first; resolvers stay here
const prompts: (QmPrompt & { resolve: (v: string | null) => void, onShared: (v: boolean) => void })[] = []
const publishPrompts = () => set({ qmPrompts: prompts.map(({ resolve: _r, onShared: _o, ...p }) => p) })

function removePrompt (id: string) {
  const i = prompts.findIndex(p => p.id === id)
  if (i < 0) return null
  const [p] = prompts.splice(i, 1)
  publishPrompts()
  return p
}

function openPrompt (step: Step, qm: QuickCommand, tabId: string | null, shared: boolean, multi: boolean, onShared: (v: boolean) => void): Dialog {
  let resolve!: (v: string | null) => void
  const answer = new Promise<string | null>(r => { resolve = r })
  const tab = get().tabs.find(x => x.id === tabId)
  const id = uid()
  prompts.push({
    id, name: qm.name, label: step.value, hidden: step.type === 'prompt' && step.hidden, multi, shared,
    tabTitle: tab ? `${tab.tabCount}. ${tabTitle(tab)}` : '', resolve, onShared
  })
  publishPrompts()
  return { answer, close: () => { removePrompt(id) } }
}

function runInTab (qm: QuickCommand, tabId: string, askInput: (s: Step, i: number) => ReturnType<ReturnType<typeof createAskGroup>['ask']>) {
  const handle = () => terminals.get(tabId)
  const steps = quickCommandSteps(qm, get().appInfo.platform === 'windows')
  // wait steps read the tab's output from the start of the run
  const watch = createOutputWatch()
  const tap = steps.some(s => s.type === 'wait') ? watch.push : null
  if (tap) handle()?.taps.add(tap)
  const entry: Entry = { qm, index: 0, total: steps.length, visible: false, waitFor: '', asking: false, stop: () => {} }
  const run = runSteps(steps, {
    send: data => { watch.mark(); handle()?.input(data) },
    watchText: watch.watch,
    askInput,
    isAlive: () => !!handle(),
    resolveText: parseTemplates,
    getKeyOptions: () => ({ applicationCursor: !!handle()?.term.modes.applicationCursorKeysMode }),
    onStep: (index, step) => {
      Object.assign(entry, { index, waitFor: step.type === 'wait' ? step.value : '', asking: step.type === 'prompt' })
      if (entry.visible) publishRuns(tabId)
    }
  })
  entry.stop = run.stop
  if (!runs.has(tabId)) runs.set(tabId, new Set())
  runs.get(tabId)!.add(entry)
  const timer = setTimeout(() => { entry.visible = true; publishRuns(tabId) }, showRunAfter)
  return run.done.then(result => {
    clearTimeout(timer)
    if (tap) handle()?.taps.delete(tap)
    const set = runs.get(tabId)!
    set.delete(entry)
    if (!set.size) runs.delete(tabId)
    if (entry.visible) publishRuns(tabId)
    if (result.status === 'error') message.error(String((result.error as Error)?.message || result.error))
    else if (result.status === 'timeout') message.warning(`${t('waitTimedOut')} "${steps[result.index].value}" (${qm.name})`)
    return result
  })
}

const activeId = () => get().activeTabIds[get().currentBatch]

/** Run in the given tabs (the active one by default); prompt answers are shared across them unless turned off. */
export function runQuickCommandItem (id: string, tabIds?: string[]) {
  const qm = currentQuickCommands(get().quickCommands, get().tabs.find(x => x.id === activeId())).find(x => x.id === id)
  const ids = tabIds || [activeId()]
  if (!qm || !ids.length) return
  if (ids.includes(activeId())) terminals.get(activeId())?.term.focus()
  if (get().quickCommands.some(x => x.id === qm.id)) editItem('quickCommands', qm.id, { clickCount: (qm.clickCount || 0) + 1 })
  const multi = ids.length > 1
  const group = createAskGroup(({ step, tabId, shared }) => openPrompt(step, qm, tabId, shared, multi, v => group.setShared(v)))
  return Promise.all(ids.map(tabId => runInTab(qm, tabId, (step, index) => group.ask(step, index, tabId))))
}

/** null cancels */
export function answerQmPrompt (id: string, value: string | null) {
  removePrompt(id)?.resolve(value)
  terminals.get(activeId())?.term.focus()
}

export const setQmPromptShared = (id: string, shared: boolean) => prompts.find(p => p.id === id)?.onShared(shared)

export function stopQuickCommand (tabId = activeId()) {
  for (const entry of runs.get(tabId) || []) entry.stop()
}

// ---------- recording ----------

let recording: { tabId: string, recorder: ReturnType<typeof createRecorder> } | null = null

export function startQuickCommandRecording (tabId = activeId()) {
  const h = terminals.get(tabId)
  if (!h) return
  recording = { tabId, recorder: createRecorder(uid) }
  set({ qmRecording: { tabId, count: 0 } })
  // every keystroke is kept, a password typed now would be saved too
  message.warning(t('recordingSecretsWarning'))
  h.term.focus()
}

/** every chunk of user input, from the terminal's onData */
export function recordQuickCommandInput (tabId: string, data: string) {
  if (recording?.tabId !== tabId) return
  recording.recorder.push(data)
  const count = recording.recorder.count()
  if (count !== get().qmRecording?.count) set({ qmRecording: { tabId, count } })
}

/** save: the steps open in the new quick command form */
export function stopQuickCommandRecording (save = true) {
  const r = recording
  recording = null
  set({ qmRecording: null })
  if (!save || !r) return
  const steps: SavedStep[] = r.recorder.done()
  if (!steps.length) message.info(t('nothingRecorded'))
  else set({ qmRecordedSteps: steps })
}
