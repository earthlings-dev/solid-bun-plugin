/** Install both observers in the application's reactive graph before mounting the picker. */
import { installDiagnosticsBridge } from '@solidjs/diagnostics/browser'
import { enablePerformanceTracks } from '@solidjs/web/performance-tracks'

const bridge = installDiagnosticsBridge()
const release = enablePerformanceTracks({ rich: true })
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    if (bridge.active()) bridge.end()
    release()
  })
await import('./development')
