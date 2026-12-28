import { Catalog } from './catalog'
import { runCheck } from './checks'
process.umask(0o077)
const c = new Catalog()
runCheck(c, process.argv[2])
  .catch(() => {
    process.exitCode = 1
  })
  .finally(() => c.close())
