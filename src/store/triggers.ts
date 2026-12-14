/**
 * Triggers (electerm store/trigger.js). Global rules are a db collection;
 * a tab adds its bookmark's / session's own rules and may switch global
 * ones on or off for itself only.
 */
import { normalizeTrigger, type Trigger } from '../components/terminal/triggers'
import type { Tab } from '../types'

/** global rules with this tab's on/off overrides, then the tab's own rules */
export function effectiveTriggers (globals: Trigger[], tab?: Tab): Trigger[] {
  const overrides = tab?.triggerOverrides || {}
  return [
    ...globals.filter(t => t?.match?.value).map(t => normalizeTrigger({ ...t, enabled: t.id in overrides ? overrides[t.id] : t.enabled !== false })),
    ...(tab?.triggers || []).map(t => normalizeTrigger(t))
  ].filter(t => t.enabled && t.match.value)
}
