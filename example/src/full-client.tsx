import { hydrate } from '@solidjs/web'

import { Office } from './full'
import { root } from './root'
hydrate(() => <Office />, root)
